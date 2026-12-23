'use strict';

/**
 * ClaimShield AI Chatbot — Data-grounded (RAG) conversational assistant.
 * Queries live SQLite tables, trained ML models, and ETL pipeline runs.
 * Automatically upgrades responses with OpenAI or Gemini when an API key
 * is set in environment variables (`OPENAI_API_KEY` or `GEMINI_API_KEY`).
 */

const { getModelSummary, predictClaim } = require('./mlPredictor');
const { getEtlStatus } = require('../etl/pipeline');

function ensureChatTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      provider TEXT DEFAULT 'ClaimShield-RAG',
      citations_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_chat_user ON chat_messages(user_id, id DESC);
  `);
}

function fmtUsd(v) {
  const n = Number(v) || 0;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  return `$${Math.round(n).toLocaleString()}`;
}

function buildGroundedContext(db, message, user) {
  const lower = message.toLowerCase();
  const citations = [];
  const suggestions = [];
  let reply = '';

  // 1. Specific claim lookup (e.g. CLM-18874 or 18874 or CLM-8762)
  const claimMatch = message.match(/\b(CLM-[A-Z0-9-]+|\d{4,6})\b/i);
  if (claimMatch && !lower.includes('202') && (lower.includes('claim') || lower.includes('clm-') || lower.includes('lookup') || lower.includes('check') || lower.includes('score') || lower.includes('explain'))) {
    const token = claimMatch[1].toUpperCase();
    const lookupNum = token.startsWith('CLM-') ? token : `CLM-${token}`;
    const row = db.prepare(`
      SELECT c.*, p.name AS provider_name, p.historical_flag_rate
      FROM claims c JOIN providers p ON p.id = c.provider_id
      WHERE UPPER(c.claim_number) = ? LIMIT 1
    `).get(lookupNum);

    if (row) {
      const ml = predictClaim(row);
      const truth = row.is_fraudulent === 1 ? 'Fraudulent' : row.is_fraudulent === 0 ? 'Legitimate' : 'Unlabeled (new)';
      reply = [
        `**${row.claim_number}** (${row.policy_number}) — **${row.risk_level} Risk (${row.risk_score}/100)**`,
        `• Provider: ${row.provider_name} (${row.provider_type} · ${row.provider_specialty}, ${Number(row.historical_flag_rate).toFixed(1)}% historical fraud rate)`,
        `• Billing: **${fmtUsd(row.billed_amount)}** for ${row.num_procedures} procedure(s), ${row.claim_type} / ${row.admission_type}`,
        `• Distance: ${Math.round(row.distance_miles)} mi · LOS: ${row.length_of_stay}d · Late: ${row.submitted_late ? 'Yes' : 'No'}`,
        `• Ground Truth: **${truth}** · Current Status: **${row.status}**`,
        ml.available
          ? `• ML Ensemble Probability: **${ml.probabilities.ensemble}%** (RF ${ml.probabilities.random_forest}%, LR ${ml.probabilities.logistic_regression}%, NB ${ml.probabilities.gaussian_nb}%) → *${ml.verdict}*`
          : '',
        `• Recommendation: ${row.risk_recommendation}`,
      ].filter(Boolean).join('\n');
      citations.push({ type: 'claim', id: row.id, label: `Open ${row.claim_number} (${row.risk_score}/100)` });
      suggestions.push('Top high-risk hospitals', 'Compare ML models', 'How is the fraud risk score calculated?');
      return { reply, citations, suggestions };
    }
  }

  // 2. Policy number lookup (XAI...)
  const polMatch = message.match(/\b(XAI\d{6,12})\b/i);
  if (polMatch) {
    const pol = polMatch[1].toUpperCase();
    const rows = db.prepare(`SELECT id, claim_number, billed_amount, risk_score, risk_level, status, is_fraudulent FROM claims WHERE UPPER(policy_number) = ? ORDER BY service_date DESC LIMIT 5`).all(pol);
    if (rows.length) {
      reply = `Found **${rows.length}** claim(s) for policy **${pol}**:\n` + rows.map((r) =>
        `• **${r.claim_number}** — ${fmtUsd(r.billed_amount)} · Risk **${r.risk_score}/100 (${r.risk_level})** · Status: ${r.status}`
      ).join('\n');
      rows.forEach((r) => citations.push({ type: 'claim', id: r.id, label: `Open ${r.claim_number}` }));
      suggestions.push(`Explain ${rows[0].claim_number}`, 'What are the top fraud drivers?');
      return { reply, citations, suggestions };
    }
    return {
      reply: `I couldn't find any claims matching policy **${pol}** in the database. Double-check the policy number (e.g., \`XAI956194550\`).`,
      citations: [],
      suggestions: ['Check claim CLM-8762', 'Show overall fraud stats'],
    };
  }

  // 3. ML Models / Accuracy / Random Forest / Logistic Regression
  if (/\b(ml|machine learning|model|random forest|logistic|naive bayes|accuracy|auc|f1|precision|recall|ensemble)\b/.test(lower)) {
    const m = getModelSummary();
    if (!m.available) {
      return { reply: 'ML models are not trained yet. Run `node ml/train_models.js` to train them.', citations: [], suggestions: ['Show overall fraud stats'] };
    }
    const fmt = (k) => {
      const x = m.metrics[k];
      return `• **${x.name}**: Acc **${x.accuracy}%** · AUC **${x.auc}%** · Prec **${x.precision}%** · Rec **${x.recall}%** · F1 **${x.f1}%**`;
    };
    const topFeats = m.feature_importance.slice(0, 4).map((f) => `${f.label} (${f.combined_importance}%)`).join(', ');
    reply = [
      `Trained **4 supervised ML models** on **${m.train_rows.toLocaleString()}** Kaggle claims (evaluated on **${m.test_rows.toLocaleString()}** unseen holdout claims):`,
      fmt('ensemble'),
      fmt('random_forest'),
      fmt('logistic_regression'),
      fmt('gaussian_nb'),
      `\n**Top Predictive Features:** ${topFeats}.`,
    ].join('\n');
    suggestions.push('What are the top fraud drivers?', 'Check claim CLM-8762', 'Show ETL status');
    return { reply, citations: [{ type: 'nav', nav: 'ml', label: 'Open ML Studio' }], suggestions };
  }

  // 4. ETL / Data quality / Pipeline
  if (/\b(etl|pipeline|extract|transform|load|data quality|duplicate|csv|warehouse)\b/.test(lower)) {
    const etl = getEtlStatus(db);
    if (!etl.latest) {
      return { reply: 'No ETL pipeline runs recorded yet. Open **ETL Pipeline** and click **Run ETL Now**.', citations: [{ type: 'nav', nav: 'etl', label: 'Open ETL Pipeline' }], suggestions: [] };
    }
    const r = etl.latest;
    reply = [
      `Latest ETL run: **${r.run_code}** (${r.status})`,
      `• Extracted & Transformed: **${r.transformed_rows.toLocaleString()}** rows across 3 Kaggle CSVs`,
      `• Duplicates flagged: **${r.duplicates_flagged}** Claim_ID collisions`,
      `• Data Quality Score: **${r.quality_score}%** · Runtime: **${r.duration_ms} ms**`,
      `• Output artifact: \`etl/output/warehouse_summary.json\` (S3/Glue ready).`,
    ].join('\n');
    suggestions.push('Compare ML models', 'Tell me about AWS deployment');
    return { reply, citations: [{ type: 'nav', nav: 'etl', label: 'Open ETL Pipeline' }], suggestions };
  }

  // 5. AWS / Cloud / Docker / Spring Boot
  if (/\b(aws|cloud|s3|ecs|fargate|lambda|rds|terraform|cloudformation|deploy|docker|spring|java|microservice)\b/.test(lower)) {
    reply = [
      `**ClaimShield Cloud & Microservices Architecture:**`,
      `• **Spring Boot 3.3 (Java 17)** microservice in \`spring-service/\` exposes \`/api/v1/claims\`, \`/api/v1/predict\`, and \`/api/v1/health\` with H2 (dev) & RDS PostgreSQL (prod).`,
      `• **AWS CloudFormation & Terraform** templates in \`aws/\` provision VPC, ALB, ECS Fargate, ECR, RDS PostgreSQL, S3 data lake, CloudWatch alarms, and Bedrock IAM policy.`,
      `• **Serverless AWS Lambda** (\`aws/lambda/fraud-scorer.mjs\`) scores incoming claim events automatically.`,
      `• **Docker & GitHub Actions CI/CD** (\`docker-compose.yml\`, \`.github/workflows/aws-deploy.yml\`) build and deploy both Node.js & Spring Boot containers.`,
    ].join('\n');
    suggestions.push('Compare ML models', 'Show ETL status', 'Generate executive report');
    return { reply, citations: [{ type: 'nav', nav: 'cloud', label: 'Open Cloud & Spring' }], suggestions };
  }

  // 6. Top fraud drivers / specialties / provider types
  if (/\b(driver|why fraud|specialty|provider type|specialist|cardiology|orthopedic|procedure|distance|pattern)\b/.test(lower)) {
    const pTypes = db.prepare(`SELECT provider_type, ROUND(100.0*SUM(CASE WHEN is_fraudulent=1 THEN 1 ELSE 0 END)/COUNT(*),1) AS rate, COUNT(*) AS n FROM claims WHERE source_dataset='kaggle_fraud' GROUP BY provider_type ORDER BY rate DESC LIMIT 3`).all();
    const specs = db.prepare(`SELECT provider_specialty, ROUND(100.0*SUM(CASE WHEN is_fraudulent=1 THEN 1 ELSE 0 END)/COUNT(*),1) AS rate FROM claims WHERE source_dataset='kaggle_fraud' GROUP BY provider_specialty ORDER BY rate DESC LIMIT 3`).all();
    reply = [
      `**Top Real Fraud Drivers (20,100 Kaggle Claims):**`,
      `• **Provider Type:** ${pTypes.map((p) => `${p.provider_type} (${p.rate}%)`).join(', ')}`,
      `• **Specialty:** ${specs.map((s) => `${s.provider_specialty} (${s.rate}%)`).join(', ')}`,
      `• **Procedure Count:** **8–10 procedures** = **43.8%** fraud (vs 12.8% for 3–7)`,
      `• **Billing Band:** **$500K–$1.5M** = **34.9%** fraud (vs 6.4% under $500K)`,
      `• **Distance:** **≥500 miles** = **31.7%** fraud (vs 18.2% local)`,
    ].join('\n');
    suggestions.push('Top high-risk hospitals', 'Compare ML models', 'Check claim CLM-8762');
    return { reply, citations: [{ type: 'nav', nav: 'insights', label: 'Open Dataset Insights' }], suggestions };
  }

  // 7. Hospitals / providers
  if (/\b(hospital|provider|clinic|risky|worst|top risk)\b/.test(lower)) {
    const rows = db.prepare(`SELECT name, specialty, historical_flag_rate, fraud_dataset_claims, total_dataset_claims FROM providers WHERE total_dataset_claims >= 15 ORDER BY historical_flag_rate DESC LIMIT 5`).all();
    reply = `**Top 5 Highest-Risk Hospitals (min. 15 claims):**\n` + rows.map((p, i) =>
      `${i + 1}. **${p.name}** (${p.specialty}) — **${Number(p.historical_flag_rate).toFixed(1)}%** fraud (${p.fraud_dataset_claims}/${p.total_dataset_claims})`
    ).join('\n');
    suggestions.push('What are the top fraud drivers?', 'Compare ML models');
    return { reply, citations: [{ type: 'nav', nav: 'providers', label: 'View All 1,000 Providers' }], suggestions };
  }

  // 8. Health benchmarks / smoker / diabetes / disease
  if (/\b(smoke|smoker|bmi|diabetes|disease|cancer|heart|health|cost|benchmark)\b/.test(lower)) {
    const smoker = db.prepare(`SELECT smoker, ROUND(AVG(claim_cost),0) AS avg_cost, COUNT(*) AS cnt FROM member_health_profiles GROUP BY smoker`).all();
    const sYes = smoker.find((x) => x.smoker === 1);
    const sNo = smoker.find((x) => x.smoker === 0);
    const ratio = sYes && sNo ? (sYes.avg_cost / sNo.avg_cost).toFixed(1) : '3.8';
    const topDis = db.prepare(`SELECT hereditary_diseases AS d, ROUND(AVG(claim_cost),0) AS c FROM member_health_profiles GROUP BY hereditary_diseases ORDER BY c DESC LIMIT 3`).all();
    reply = [
      `**Health Cost Benchmarks (15,000 Kaggle Profiles):**`,
      `• **Smokers:** Avg **${fmtUsd(sYes?.avg_cost)}** (${sYes?.cnt.toLocaleString()} members) vs **Non-Smokers:** **${fmtUsd(sNo?.avg_cost)}** — **${ratio}× higher**`,
      `• **Highest-Cost Conditions:** ${topDis.map((x) => `${x.d} (${fmtUsd(x.c)})`).join(', ')}`,
    ].join('\n');
    suggestions.push('Show overall fraud stats', 'Compare ML models');
    return { reply, citations: [{ type: 'nav', nav: 'health', label: 'Open Health Benchmarks' }], suggestions };
  }

  // 9. GenAI / letters / report
  if (/\b(genai|generative|letter|brief|memo|report|draft|appeal|denial)\b/.test(lower)) {
    reply = `You can generate **SIU Investigation Briefs**, **Denial / Appeal Letters**, **Executive Board Reports**, and **Plain-English Claim Explainers** right inside the **GenAI Studio** tab — grounded in live SQLite claims and ML probabilities.`;
    suggestions.push('Compare ML models', 'Show overall fraud stats');
    return { reply, citations: [{ type: 'nav', nav: 'genai', label: 'Open GenAI Studio' }], suggestions };
  }

  // 10. Default: Live Portfolio Summary
  const kpi = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(billed_amount) AS billed,
           SUM(CASE WHEN is_fraudulent=1 THEN 1 ELSE 0 END) AS fraud,
           SUM(CASE WHEN risk_level IN ('High','Critical') THEN 1 ELSE 0 END) AS flagged,
           ROUND(AVG(risk_score),1) AS avg_risk
    FROM claims
  `).get();
  const topFlagged = db.prepare(`SELECT id, claim_number, billed_amount, risk_score FROM claims ORDER BY risk_score DESC, billed_amount DESC LIMIT 3`).all();
  reply = [
    `Hello ${user.full_name.split(' ')[0]}! Here is your live **ClaimShield Snapshot**:`,
    `• Total Claims: **${kpi.total.toLocaleString()}** (Total Billed: **${fmtUsd(kpi.billed)}**)`,
    `• Labeled Fraud: **${kpi.fraud.toLocaleString()}** (**${((kpi.fraud / Math.max(1, kpi.total)) * 100).toFixed(1)}%**) · Flagged High/Critical: **${kpi.flagged.toLocaleString()}**`,
    `• Average Risk Score: **${kpi.avg_risk}/100**`,
    `\nTry asking me to *check a claim number* (e.g. \`CLM-8762\`), *compare ML models*, *show top fraud drivers*, *check ETL status*, or *explain AWS deployment*.`,
  ].join('\n');
  topFlagged.forEach((c) => citations.push({ type: 'claim', id: c.id, label: `${c.claim_number} (${c.risk_score}/100)` }));
  suggestions.push('Compare ML models', 'What are the top fraud drivers?', 'Top high-risk hospitals', 'Show ETL status', 'Tell me about AWS deployment');
  return { reply, citations, suggestions };
}

async function callOptionalLlm(systemContext, userMessage) {
  const openAiKey = process.env.OPENAI_API_KEY;
  if (openAiKey) {
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openAiKey}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: `You are ClaimShield AI, a helpful health insurance fraud analytics assistant. Use ONLY the verified database context below and keep answers crisp.\n\nCONTEXT:\n${systemContext}` },
          { role: 'user', content: userMessage },
        ],
        temperature: 0.25,
        max_tokens: 420,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      const text = data.choices?.[0]?.message?.content;
      if (text) return { text, provider: 'OpenAI LLM (RAG)' };
    }
  }

  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `You are ClaimShield AI. Answer concisely using this verified database context:\n${systemContext}\n\nUser Question: ${userMessage}` }] }],
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) return { text, provider: 'Gemini LLM (RAG)' };
    }
  }

  return null;
}

async function askChatbot(db, user, message) {
  ensureChatTables(db);
  const cleanMsg = String(message || '').trim().slice(0, 1200);
  if (!cleanMsg) throw new Error('Please enter a message.');

  db.prepare(`INSERT INTO chat_messages (user_id, role, content) VALUES (?, 'user', ?)`).run(user.id, cleanMsg);

  const grounded = buildGroundedContext(db, cleanMsg, user);
  let finalReply = grounded.reply;
  let provider = 'ClaimShield-RAG (Local)';

  try {
    const llm = await callOptionalLlm(grounded.reply, cleanMsg);
    if (llm) {
      finalReply = llm.text;
      provider = llm.provider;
    }
  } catch {
    // Gracefully stay on grounded local RAG engine
  }

  db.prepare(`INSERT INTO chat_messages (user_id, role, content, provider, citations_json) VALUES (?, 'assistant', ?, ?, ?)`)
    .run(user.id, finalReply, provider, JSON.stringify(grounded.citations));

  return {
    reply: finalReply,
    provider,
    citations: grounded.citations,
    suggestions: grounded.suggestions,
  };
}

function getChatHistory(db, userId) {
  ensureChatTables(db);
  return db.prepare(`SELECT id, role, content, provider, citations_json, created_at FROM chat_messages WHERE user_id = ? ORDER BY id ASC LIMIT 60`)
    .all(userId)
    .map((r) => ({ ...r, citations: JSON.parse(r.citations_json || '[]') }));
}

function clearChatHistory(db, userId) {
  ensureChatTables(db);
  db.prepare('DELETE FROM chat_messages WHERE user_id = ?').run(userId);
}

module.exports = { ensureChatTables, askChatbot, getChatHistory, clearChatHistory };
