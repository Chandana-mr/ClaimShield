'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('../lib/auth');
const { assessClaimRisk } = require('../lib/fraudEngine');

const DB_DIR = path.join(__dirname);
const DB_PATH = path.join(DB_DIR, 'claimshield_kaggle.db');
const DATA_DIR = path.join(__dirname, '..', 'data');

let dbInstance = null;

function parseCsvLines(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  if (!lines.length) return [];
  const headers = lines[0].split(',').map((h) => h.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const cols = line.split(',');
    const obj = {};
    for (let j = 0; j < headers.length; j += 1) {
      obj[headers[j]] = (cols[j] || '').trim();
    }
    rows.push(obj);
  }
  return rows;
}

function getDb() {
  if (!dbInstance) {
    fs.mkdirSync(DB_DIR, { recursive: true });
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA synchronous = NORMAL;');
    initSchema(dbInstance);
    seedIfEmpty(dbInstance);
  }
  return dbInstance;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'policyholder' CHECK (role IN ('policyholder', 'adjuster', 'investigator', 'admin')),
      policy_number TEXT,
      phone TEXT,
      department TEXT,
      status TEXT NOT NULL DEFAULT 'Active',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS providers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_code TEXT NOT NULL UNIQUE,
      hospital_id TEXT,
      name TEXT NOT NULL,
      provider_type TEXT NOT NULL DEFAULT 'Hospital',
      specialty TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT DEFAULT '',
      network_status TEXT NOT NULL CHECK (network_status IN ('In-Network', 'Out-of-Network')),
      risk_tier TEXT NOT NULL CHECK (risk_tier IN ('Low', 'Medium', 'High')),
      total_dataset_claims INTEGER NOT NULL DEFAULT 0,
      fraud_dataset_claims INTEGER NOT NULL DEFAULT 0,
      historical_flag_rate REAL NOT NULL DEFAULT 0,
      avg_claim_amount REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      claim_number TEXT NOT NULL UNIQUE,
      user_id INTEGER,
      patient_id TEXT,
      patient_name TEXT NOT NULL,
      patient_age INTEGER DEFAULT 0,
      patient_gender TEXT DEFAULT '',
      patient_city TEXT DEFAULT '',
      patient_state TEXT DEFAULT '',
      policy_number TEXT NOT NULL,
      policy_exp_date TEXT,
      provider_id INTEGER NOT NULL,
      hospital_id TEXT,
      provider_type TEXT DEFAULT 'Hospital',
      provider_specialty TEXT DEFAULT 'General Practice',
      claim_type TEXT NOT NULL,
      admission_type TEXT DEFAULT 'Elective',
      discharge_type TEXT DEFAULT 'Home',
      diagnosis_code TEXT NOT NULL,
      procedure_code TEXT NOT NULL,
      num_procedures INTEGER DEFAULT 1,
      service_date TEXT NOT NULL,
      claim_date TEXT,
      submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
      billed_amount REAL NOT NULL,
      approved_amount REAL DEFAULT 0,
      deductible REAL DEFAULT 0,
      copay REAL DEFAULT 0,
      length_of_stay INTEGER DEFAULT 0,
      prior_claims_90d INTEGER DEFAULT 0,
      prev_claims_provider INTEGER DEFAULT 0,
      distance_miles REAL DEFAULT 0,
      submitted_late INTEGER DEFAULT 0,
      is_fraudulent INTEGER,
      is_duplicate INTEGER DEFAULT 0,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted', 'Under Review', 'Flagged', 'Investigating', 'Approved', 'Denied')),
      risk_score INTEGER NOT NULL DEFAULT 0,
      risk_level TEXT NOT NULL DEFAULT 'Low' CHECK (risk_level IN ('Low', 'Medium', 'High', 'Critical')),
      risk_recommendation TEXT,
      risk_factors_json TEXT NOT NULL DEFAULT '[]',
      assigned_to TEXT,
      reviewer_notes TEXT,
      source_dataset TEXT DEFAULT 'user',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (provider_id) REFERENCES providers(id)
    );

    CREATE TABLE IF NOT EXISTS enhanced_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      claim_id TEXT NOT NULL,
      patient_id TEXT,
      provider_id TEXT,
      claim_amount REAL NOT NULL,
      claim_date TEXT,
      diagnosis_code TEXT,
      procedure_code TEXT,
      patient_age INTEGER,
      patient_gender TEXT,
      provider_specialty TEXT,
      claim_status TEXT,
      patient_income REAL,
      marital_status TEXT,
      employment_status TEXT,
      provider_location TEXT,
      claim_type TEXT,
      submission_method TEXT
    );

    CREATE TABLE IF NOT EXISTS member_health_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      age INTEGER,
      sex TEXT,
      weight REAL,
      bmi REAL,
      hereditary_diseases TEXT,
      no_of_dependents INTEGER,
      smoker INTEGER,
      city TEXT,
      bloodpressure INTEGER,
      diabetes INTEGER,
      regular_ex INTEGER,
      job_title TEXT,
      claim_cost REAL
    );

    CREATE TABLE IF NOT EXISTS fraud_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      claim_id INTEGER NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('Low', 'Medium', 'High', 'Critical')),
      rule_code TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Investigating', 'Resolved', 'Dismissed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      resolved_by TEXT,
      FOREIGN KEY (claim_id) REFERENCES claims(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS model_metrics (
      id INTEGER PRIMARY KEY,
      dataset_name TEXT,
      total_evaluated INTEGER,
      true_positives INTEGER,
      false_positives INTEGER,
      true_negatives INTEGER,
      false_negatives INTEGER,
      accuracy REAL,
      precision_score REAL,
      recall_score REAL,
      f1_score REAL,
      threshold INTEGER,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_claims_policy ON claims(policy_number);
    CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
    CREATE INDEX IF NOT EXISTS idx_claims_risk ON claims(risk_level, risk_score DESC);
    CREATE INDEX IF NOT EXISTS idx_claims_fraud ON claims(is_fraudulent);
    CREATE INDEX IF NOT EXISTS idx_claims_service_type ON claims(claim_type);
    CREATE INDEX IF NOT EXISTS idx_claims_prov_type ON claims(provider_type);
    CREATE INDEX IF NOT EXISTS idx_claims_specialty ON claims(provider_specialty);
    CREATE INDEX IF NOT EXISTS idx_claims_date ON claims(service_date DESC);
    CREATE INDEX IF NOT EXISTS idx_claims_user ON claims(user_id);
    CREATE INDEX IF NOT EXISTS idx_alerts_status ON fraud_alerts(status, severity);
    CREATE INDEX IF NOT EXISTS idx_enh_status ON enhanced_claims(claim_status);
    CREATE INDEX IF NOT EXISTS idx_enh_method ON enhanced_claims(submission_method);
    CREATE INDEX IF NOT EXISTS idx_health_smoker ON member_health_profiles(smoker);
    CREATE INDEX IF NOT EXISTS idx_health_disease ON member_health_profiles(hereditary_diseases);
  `);
}

function logAudit(db, { userId = null, userName = 'System', action, entityType, entityId = null, details = '' }) {
  db.prepare(`
    INSERT INTO audit_logs (user_id, user_name, action, entity_type, entity_id, details)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(userId, userName, action, entityType, entityId != null ? String(entityId) : null, details);
}

function seedIfEmpty(db) {
  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, policy_number, phone, department)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    [
      ['Dr. Elena Vance', 'admin@claimshield.com', hashPassword('Admin@1234'), 'admin', 'CS-STAFF-001', '+1 (555) 204-8801', 'Fraud Analytics & SIU'],
      ['Marcus Chen', 'adjuster@claimshield.com', hashPassword('Adjuster@1234'), 'adjuster', 'CS-STAFF-014', '+1 (555) 204-8814', 'Claims Adjudication'],
      ['Sofia Rodriguez', 'siu@claimshield.com', hashPassword('Investigate@1234'), 'investigator', 'CS-STAFF-022', '+1 (555) 204-8822', 'Special Investigations Unit'],
      ['Maya Patel', 'maya.patel@example.com', hashPassword('Member@1234'), 'policyholder', 'XAI956194550', '+1 (555) 391-4420', 'Member — Premier PPO'],
      ['Daniel Brooks', 'daniel.brooks@example.com', hashPassword('Member@1234'), 'policyholder', 'XAI215993963', '+1 (555) 682-1940', 'Member — Family HMO'],
    ].forEach((u) => insertUser.run(...u));
  }

  const claimsCount = db.prepare('SELECT COUNT(*) AS count FROM claims').get().count;
  if (claimsCount === 0) {
    importSyntheticClaims(db);
  }

  const enhCount = db.prepare('SELECT COUNT(*) AS count FROM enhanced_claims').get().count;
  if (enhCount === 0) {
    importEnhancedClaims(db);
  }

  const healthCount = db.prepare('SELECT COUNT(*) AS count FROM member_health_profiles').get().count;
  if (healthCount === 0) {
    importHealthProfiles(db);
  }
}

function buildHospitalName(hospitalId, type, city) {
  const prefixes = ['Mercy', 'Harborview', 'Summit', 'Pacific', 'Northstar', 'Crestline', 'Beacon', 'Valley', 'Riverside', 'Metro', 'Pinecrest', 'Oakridge'];
  const idx = Number(hospitalId) || 0;
  const prefix = prefixes[idx % prefixes.length];
  return `${prefix} ${type} #${hospitalId} (${city})`;
}

function importSyntheticClaims(db) {
  const filePath = path.join(DATA_DIR, 'synthetic_health_claims.csv');
  if (!fs.existsSync(filePath)) return;

  const rows = parseCsvLines(filePath);
  const maya = db.prepare('SELECT id FROM users WHERE email = ?').get('maya.patel@example.com');
  const daniel = db.prepare('SELECT id FROM users WHERE email = ?').get('daniel.brooks@example.com');

  // Pass 1: Aggregate providers by Hospital_ID and detect duplicate Claim_IDs
  const providerAgg = new Map();
  const claimIdCounts = new Map();

  for (const r of rows) {
    const cid = r.Claim_ID;
    claimIdCounts.set(cid, (claimIdCounts.get(cid) || 0) + 1);

    const hid = r.Hospital_ID || '0';
    let p = providerAgg.get(hid);
    if (!p) {
      p = {
        hospital_id: hid,
        provider_type: r.Provider_Type || 'Hospital',
        specialty: r.Provider_Specialty || 'General Practice',
        city: r.Provider_City || 'Unknown',
        state: r.Provider_State || '',
        total: 0,
        fraud: 0,
        sumAmount: 0,
        typeCounts: {},
        specCounts: {},
      };
      providerAgg.set(hid, p);
    }
    p.total += 1;
    if (r.Is_Fraudulent === 'True') p.fraud += 1;
    p.sumAmount += Number(r.Claim_Amount) || 0;
    p.typeCounts[r.Provider_Type] = (p.typeCounts[r.Provider_Type] || 0) + 1;
    p.specCounts[r.Provider_Specialty] = (p.specCounts[r.Provider_Specialty] || 0) + 1;
  }

  const pickTop = (obj, fallback) => {
    const entries = Object.entries(obj);
    if (!entries.length) return fallback;
    entries.sort((a, b) => b[1] - a[1]);
    return entries[0][0];
  };

  db.exec('BEGIN TRANSACTION');
  try {
    const insertProv = db.prepare(`
      INSERT INTO providers (
        provider_code, hospital_id, name, provider_type, specialty, city, state,
        network_status, risk_tier, total_dataset_claims, fraud_dataset_claims,
        historical_flag_rate, avg_claim_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const providerIdMap = new Map();
    const providerMetaMap = new Map();

    for (const [hid, agg] of providerAgg.entries()) {
      const domType = pickTop(agg.typeCounts, agg.provider_type);
      const domSpec = pickTop(agg.specCounts, agg.specialty);
      const flagRate = agg.total > 0 ? (agg.fraud / agg.total) * 100 : 0;
      const avgAmt = agg.total > 0 ? agg.sumAmount / agg.total : 0;
      const riskTier = flagRate >= 35 ? 'High' : flagRate >= 20 ? 'Medium' : 'Low';
      const networkStatus = domType === 'Specialist Office' || flagRate >= 40 ? 'Out-of-Network' : 'In-Network';
      const code = `HSP-${String(hid).padStart(4, '0')}`;
      const name = buildHospitalName(hid, domType, agg.city);

      const res = insertProv.run(
        code, hid, name, domType, domSpec, agg.city, agg.state,
        networkStatus, riskTier, agg.total, agg.fraud,
        Number(flagRate.toFixed(2)), Number(avgAmt.toFixed(2))
      );
      const pid = Number(res.lastInsertRowid);
      providerIdMap.set(hid, pid);
      providerMetaMap.set(hid, {
        id: pid,
        provider_type: domType,
        specialty: domSpec,
        historical_flag_rate: flagRate,
      });
    }

    const insertClaim = db.prepare(`
      INSERT INTO claims (
        claim_number, user_id, patient_id, patient_name, patient_age, patient_gender,
        patient_city, patient_state, policy_number, policy_exp_date, provider_id,
        hospital_id, provider_type, provider_specialty, claim_type, admission_type,
        discharge_type, diagnosis_code, procedure_code, num_procedures, service_date,
        claim_date, submitted_at, billed_amount, approved_amount, deductible, copay,
        length_of_stay, prior_claims_90d, prev_claims_provider, distance_miles,
        submitted_late, is_fraudulent, is_duplicate, description, status, risk_score,
        risk_level, risk_recommendation, risk_factors_json, assigned_to, source_dataset
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kaggle_fraud')
    `);

    const insertAlert = db.prepare(`
      INSERT INTO fraud_alerts (claim_id, severity, rule_code, title, description, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'Open', ?)
    `);

    // Confusion matrix evaluation at threshold >= 48 (High / Critical)
    let tp = 0; let fp = 0; let tn = 0; let fn = 0;
    const threshold = 48;
    const seenClaimIds = new Map();
    let alertsCreated = 0;

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const hid = r.Hospital_ID || '0';
      const provId = providerIdMap.get(hid);
      const provMeta = providerMetaMap.get(hid);
      const baseCid = r.Claim_ID || String(i + 1);
      const seenCount = (seenClaimIds.get(baseCid) || 0) + 1;
      seenClaimIds.set(baseCid, seenCount);
      const isDuplicate = (claimIdCounts.get(baseCid) || 0) > 1 ? 1 : 0;
      const claimNumber = seenCount === 1 ? `CLM-${baseCid}` : `CLM-${baseCid}-DUP${seenCount}`;

      const billedAmount = Number(r.Claim_Amount) || 0;
      const deductible = Number(r.Deductible_Amount) || 0;
      const copay = Number(r.CoPay_Amount) || 0;
      const los = Number(r.Length_of_Stay_Days) || 0;
      const numProc = Number(r.Number_of_Procedures) || 1;
      const dist = Number(r.Provider_Patient_Distance_Miles) || 0;
      const submittedLate = r.Claim_Submitted_Late === 'True' ? 1 : 0;
      const isFraud = r.Is_Fraudulent === 'True' ? 1 : 0;
      const prevPatient = Number(r.Number_of_Previous_Claims_Patient) || 0;
      const prevProv = Number(r.Number_of_Previous_Claims_Provider) || 0;

      const assessment = assessClaimRisk({
        provider_type: r.Provider_Type,
        provider_specialty: r.Provider_Specialty,
        claim_type: r.Service_Type,
        admission_type: r.Admission_Type,
        billed_amount: billedAmount,
        num_procedures: numProc,
        distance_miles: dist,
        length_of_stay: los,
        submitted_late: Boolean(submittedLate),
        prior_claims_90d: prevPatient,
        provider_flag_rate: provMeta.historical_flag_rate,
      }, { provider: provMeta, isDuplicate: Boolean(isDuplicate) });

      const predictedFraud = assessment.score >= threshold;
      if (predictedFraud && isFraud) tp += 1;
      else if (predictedFraud && !isFraud) fp += 1;
      else if (!predictedFraud && !isFraud) tn += 1;
      else fn += 1;

      let status = 'Submitted';
      let approvedAmount = 0;
      let assignedTo = 'Unassigned';
      if (assessment.level === 'Critical') {
        status = 'Investigating';
        assignedTo = 'Sofia Rodriguez';
      } else if (assessment.level === 'High') {
        status = 'Flagged';
        assignedTo = 'Dr. Elena Vance';
      } else if (assessment.level === 'Medium') {
        status = 'Under Review';
        assignedTo = 'Marcus Chen';
      } else {
        status = 'Approved';
        approvedAmount = Math.max(0, billedAmount - deductible - copay);
        assignedTo = 'Auto-Adjudicator';
      }

      // Link the first two demo policyholders' exact policy numbers to Maya & Daniel
      let userId = null;
      let patientName = `Patient #${r.Patient_ID}`;
      if (i === 0 && maya) { userId = maya.id; patientName = 'Maya Patel'; }
      else if (i === 1 && daniel) { userId = daniel.id; patientName = 'Daniel Brooks'; }

      const description = `${r.Admission_Type} ${r.Service_Type} (${r.Provider_Specialty}) · ${numProc} procedure(s), discharged ${r.Discharge_Type}, ${dist.toFixed(0)} mi from patient.`;
      const submittedAt = `${r.Claim_Date || r.Service_Date} 10:00:00`;

      const res = insertClaim.run(
        claimNumber, userId, r.Patient_ID, patientName, Number(r.Patient_Age) || 0, r.Patient_Gender,
        r.Patient_City, r.Patient_State, r.Policy_Number, r.Policy_Expiration_Date, provId,
        hid, r.Provider_Type, r.Provider_Specialty, r.Service_Type, r.Admission_Type,
        r.Discharge_Type, r.Diagnosis_Code, r.Procedure_Code, numProc, r.Service_Date,
        r.Claim_Date, submittedAt, billedAmount, approvedAmount, deductible, copay,
        los, prevPatient, prevProv, dist, submittedLate, isFraud, isDuplicate,
        description, status, assessment.score, assessment.level, assessment.recommendation,
        JSON.stringify(assessment.factors), assignedTo
      );

      // Persist up to 60 highest-priority open fraud alerts so the queue is fast & actionable
      if (alertsCreated < 60 && assessment.score >= 62 && assessment.alerts.length > 0) {
        const claimId = Number(res.lastInsertRowid);
        const topAlert = assessment.alerts[0];
        insertAlert.run(claimId, topAlert.severity, topAlert.rule_code, topAlert.title, topAlert.description, submittedAt);
        alertsCreated += 1;
      }
    }

    const totalEval = tp + fp + tn + fn;
    const accuracy = totalEval ? (tp + tn) / totalEval : 0;
    const precision = (tp + fp) ? tp / (tp + fp) : 0;
    const recall = (tp + fn) ? tp / (tp + fn) : 0;
    const f1 = (precision + recall) ? (2 * precision * recall) / (precision + recall) : 0;

    db.prepare(`
      INSERT OR REPLACE INTO model_metrics (
        id, dataset_name, total_evaluated, true_positives, false_positives,
        true_negatives, false_negatives, accuracy, precision_score, recall_score, f1_score, threshold
      ) VALUES (1, 'synthetic_health_claims.csv', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      totalEval, tp, fp, tn, fn,
      Number((accuracy * 100).toFixed(2)),
      Number((precision * 100).toFixed(2)),
      Number((recall * 100).toFixed(2)),
      Number((f1 * 100).toFixed(2)),
      threshold
    );

    logAudit(db, {
      userName: 'Kaggle Importer',
      action: 'DATASET_IMPORTED',
      entityType: 'Claims',
      entityId: 'synthetic_health_claims.csv',
      details: `Imported ${rows.length.toLocaleString()} real claims & ${providerAgg.size.toLocaleString()} hospitals. Model accuracy: ${(accuracy * 100).toFixed(1)}% (precision ${(precision * 100).toFixed(1)}%, recall ${(recall * 100).toFixed(1)}%).`,
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function importEnhancedClaims(db) {
  const filePath = path.join(DATA_DIR, 'enhanced_health_insurance_claims.csv');
  if (!fs.existsSync(filePath)) return;
  const rows = parseCsvLines(filePath);

  db.exec('BEGIN TRANSACTION');
  try {
    const stmt = db.prepare(`
      INSERT INTO enhanced_claims (
        claim_id, patient_id, provider_id, claim_amount, claim_date, diagnosis_code,
        procedure_code, patient_age, patient_gender, provider_specialty, claim_status,
        patient_income, marital_status, employment_status, provider_location, claim_type, submission_method
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      stmt.run(
        r.ClaimID, r.PatientID, r.ProviderID, Number(r.ClaimAmount) || 0, r.ClaimDate,
        r.DiagnosisCode, r.ProcedureCode, Number(r.PatientAge) || 0, r.PatientGender,
        r.ProviderSpecialty, r.ClaimStatus, Number(r.PatientIncome) || 0,
        r.PatientMaritalStatus, r.PatientEmploymentStatus, r.ProviderLocation,
        r.ClaimType, r.ClaimSubmissionMethod
      );
    }
    logAudit(db, {
      userName: 'Kaggle Importer',
      action: 'DATASET_IMPORTED',
      entityType: 'EnhancedClaims',
      entityId: 'enhanced_health_insurance_claims.csv',
      details: `Imported ${rows.length.toLocaleString()} enhanced claims with submission method & status metadata.`,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function importHealthProfiles(db) {
  const filePath = path.join(DATA_DIR, 'healthinsurance.csv');
  if (!fs.existsSync(filePath)) return;
  const rows = parseCsvLines(filePath);

  db.exec('BEGIN TRANSACTION');
  try {
    const stmt = db.prepare(`
      INSERT INTO member_health_profiles (
        age, sex, weight, bmi, hereditary_diseases, no_of_dependents, smoker,
        city, bloodpressure, diabetes, regular_ex, job_title, claim_cost
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      stmt.run(
        Number(r.age) || 0, r.sex, Number(r.weight) || 0, Number(r.bmi) || 0,
        r.hereditary_diseases || 'NoDisease', Number(r.no_of_dependents) || 0,
        Number(r.smoker) || 0, r.city, Number(r.bloodpressure) || 0,
        Number(r.diabetes) || 0, Number(r.regular_ex) || 0, r.job_title,
        Number(r.claim) || 0
      );
    }
    logAudit(db, {
      userName: 'Kaggle Importer',
      action: 'DATASET_IMPORTED',
      entityType: 'HealthProfiles',
      entityId: 'healthinsurance.csv',
      details: `Imported ${rows.length.toLocaleString()} member health risk & claim cost benchmark profiles.`,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  DB_PATH,
  getDb,
  logAudit,
};
