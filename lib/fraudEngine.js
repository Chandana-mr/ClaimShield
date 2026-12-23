'use strict';

/**
 * Data-driven 8-factor fraud risk scoring engine calibrated on the
 * uploaded Kaggle synthetic_health_claims.csv dataset (20,100 claims).
 *
 * Key real fraud rate signals observed in the dataset:
 *  - Provider_Type == 'Specialist Office' : 49.9% fraud (vs ~16.5% others)
 *  - Provider_Specialty Cardiology/Ortho  : 46.1% fraud (vs ~17.0% others)
 *  - Number_of_Procedures >= 8            : 43.8% fraud (vs ~12.8% for 3-7)
 *  - Claim_Amount $500K-$1.5M             : 34.9% fraud (vs  6.4% under $500K)
 *  - Admission_Type Elective/Urgent       : 32.2% fraud (vs ~18.9% others)
 *  - Distance >= 500 miles                : 31.7% fraud (vs 18.2% under 500mi)
 *  - Non-Inpatient (0-day stay)           : 27.0% fraud (vs 14.3% Inpatient)
 *  - Claim_Submitted_Late == True         : 25.4% fraud (vs 24.0% on time)
 */

const SERVICE_BENCHMARKS = {
  Inpatient: { avg: 1240000, high: 1500000, riskBase: 0 },
  Outpatient: { avg: 1240000, high: 1500000, riskBase: 6 },
  Pharmacy: { avg: 1240000, high: 1500000, riskBase: 6 },
  'Emergency Room': { avg: 1240000, high: 1500000, riskBase: 6 },
  Laboratory: { avg: 1240000, high: 1500000, riskBase: 7 },
  Ambulance: { avg: 1240000, high: 1500000, riskBase: 6 },
};

const HIGH_RISK_SPECIALTIES = new Set(['Cardiology', 'Orthopedics']);

function getRiskLevel(score) {
  if (score >= 70) return 'Critical';
  if (score >= 48) return 'High';
  if (score >= 28) return 'Medium';
  return 'Low';
}

function getRecommendation(level) {
  switch (level) {
    case 'Critical':
      return 'Freeze payout immediately and escalate to Special Investigations Unit (SIU) for forensic audit.';
    case 'High':
      return 'Hold payment pending provider credentialing, itemized procedure check, and distance verification.';
    case 'Medium':
      return 'Route to adjuster secondary review before adjudication.';
    default:
      return 'Eligible for standard auto-adjudication and fast-track payout.';
  }
}

function formatUsdShort(v) {
  const n = Number(v) || 0;
  if (n >= 1000000) return `$${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function assessClaimRisk(input, context = {}) {
  const providerType = String(input.provider_type || context.provider?.provider_type || 'Hospital').trim();
  const specialty = String(input.provider_specialty || context.provider?.specialty || 'General Practice').trim();
  const serviceType = String(input.claim_type || input.service_type || 'Outpatient').trim();
  const admissionType = String(input.admission_type || 'Elective').trim();
  const billedAmount = Math.max(0, Number(input.billed_amount) || 0);
  const numProcedures = Math.max(1, Math.round(Number(input.num_procedures) || 1));
  const distanceMiles = Math.max(0, Number(input.distance_miles) || 0);
  const lengthOfStay = Math.max(0, Math.round(Number(input.length_of_stay) || 0));
  const submittedLate = Boolean(input.submitted_late);
  const isDuplicate = Boolean(context.isDuplicate);
  const providerFlagRate = Number(context.provider?.historical_flag_rate ?? input.provider_flag_rate ?? 0);
  const prevPatientClaims = Math.max(0, Number(input.prior_claims_90d ?? input.prev_claims_patient) || 0);

  const factors = [];
  const alerts = [];
  let total = 0;

  // 1. Provider Type Risk (max 20) — strongest Kaggle fraud driver (49.9% vs 16.5%)
  let pTypePts = 0;
  let pTypeDetail = `${providerType} has a baseline historical fraud rate (~16.5%).`;
  if (providerType === 'Specialist Office') {
    pTypePts = 20;
    pTypeDetail = 'Specialist Office claims exhibit a 49.9% fraud rate in the Kaggle dataset (3× baseline).';
    alerts.push({
      severity: 'High',
      rule_code: 'PROV_TYPE_SPEC',
      title: 'High-risk Specialist Office billing',
      description: pTypeDetail,
    });
  }
  total += pTypePts;
  factors.push({
    code: 'PROVIDER_TYPE',
    label: 'Provider Type Risk',
    points: pTypePts,
    maxPoints: 20,
    severity: pTypePts >= 18 ? 'high' : 'low',
    detail: pTypeDetail,
  });

  // 2. Specialty Risk (max 16) — Cardiology 46.5%, Orthopedics 45.7%
  let specPts = 0;
  let specDetail = `${specialty} has a baseline specialty fraud rate (~17%).`;
  if (HIGH_RISK_SPECIALTIES.has(specialty)) {
    specPts = 16;
    specDetail = `${specialty} carries an elevated fraud rate (46% in dataset vs 17% across other specialties).`;
    alerts.push({
      severity: 'High',
      rule_code: 'SPEC_HIGH_RISK',
      title: `Elevated specialty risk (${specialty})`,
      description: specDetail,
    });
  }
  total += specPts;
  factors.push({
    code: 'SPECIALTY_RISK',
    label: 'Provider Specialty Risk',
    points: specPts,
    maxPoints: 16,
    severity: specPts >= 14 ? 'high' : 'low',
    detail: specDetail,
  });

  // 3. Procedure Count Anomaly (max 18) — 8+ procedures = 43.8% fraud
  let procPts = 0;
  let procDetail = `${numProcedures} procedure(s) billed — within the lowest-risk 3–7 band (12.8% historical rate).`;
  if (numProcedures >= 8) {
    procPts = 18;
    procDetail = `High procedure bundling (${numProcedures} procedures): 43.8% fraud rate in dataset (3.4× baseline).`;
    alerts.push({
      severity: 'Critical',
      rule_code: 'PROC_COUNT_HIGH',
      title: 'Excessive procedure count / unbundling',
      description: procDetail,
    });
  } else if (numProcedures <= 2) {
    procPts = 6;
    procDetail = `Low procedure count (${numProcedures} procedure(s)): elevated 26% fraud rate vs 3–7 range.`;
  }
  total += procPts;
  factors.push({
    code: 'PROCEDURE_VOLUME',
    label: 'Procedure Count Pattern',
    points: procPts,
    maxPoints: 18,
    severity: procPts >= 15 ? 'critical' : procPts >= 6 ? 'medium' : 'low',
    detail: procDetail,
  });

  // 4. Claim Amount Band (max 15) — $500K-$1.5M peaks at 34.9% fraud, <$500K is 6.4%
  let amtPts = 0;
  let amtDetail = `Claim amount ${formatUsdShort(billedAmount)} is in the low-risk tier (<$500K: 6.4% fraud rate).`;
  if (billedAmount >= 500000 && billedAmount <= 1500000) {
    amtPts = 15;
    amtDetail = `Claim amount ${formatUsdShort(billedAmount)} sits in the peak anomaly band ($500K–$1.5M: 34.9% fraud rate).`;
    alerts.push({
      severity: 'High',
      rule_code: 'AMT_ANOMALY_BAND',
      title: 'Peak fraud billing band ($500K–$1.5M)',
      description: amtDetail,
    });
  } else if (billedAmount > 1500000) {
    amtPts = 9;
    amtDetail = `High-value claim ${formatUsdShort(billedAmount)} exceeds $1.5M (21.7% historical fraud rate).`;
  }
  total += amtPts;
  factors.push({
    code: 'CLAIM_AMOUNT',
    label: 'Billing Amount Tier',
    points: amtPts,
    maxPoints: 15,
    severity: amtPts >= 13 ? 'high' : amtPts >= 8 ? 'medium' : 'low',
    detail: amtDetail,
  });

  // 5. Admission & Service Context (max 11) — Elective/Urgent (32.2%) & Non-Inpatient (27.0%)
  let ctxPts = 0;
  const ctxNotes = [];
  if (admissionType === 'Elective' || admissionType === 'Urgent') {
    ctxPts += 6;
    ctxNotes.push(`${admissionType} admission (32.2% fraud rate vs 18.9% Emergency/Trauma/Newborn).`);
  }
  if (serviceType !== 'Inpatient' && lengthOfStay === 0) {
    ctxPts += 5;
    ctxNotes.push(`Non-inpatient ${serviceType} visit (27.0% fraud rate vs 14.3% Inpatient).`);
  }
  const ctxDetail = ctxNotes.length
    ? ctxNotes.join(' ')
    : `${admissionType} / ${serviceType} (${lengthOfStay}d stay) aligns with lower-risk profile.`;
  total += ctxPts;
  factors.push({
    code: 'ADMISSION_CONTEXT',
    label: 'Admission & Service Type',
    points: ctxPts,
    maxPoints: 11,
    severity: ctxPts >= 10 ? 'high' : ctxPts >= 5 ? 'medium' : 'low',
    detail: ctxDetail,
  });

  // 6. Geographic Distance Anomaly (max 10) — 500+ miles = 31.7% fraud vs 18.2% local
  let distPts = 0;
  let distDetail = `Patient-to-provider distance (${distanceMiles.toFixed(0)} mi) is within normal regional radius (<500 mi).`;
  if (distanceMiles >= 500) {
    distPts = 10;
    distDetail = `Long-distance care (${distanceMiles.toFixed(0)} mi): claims ≥500 miles show 31.7% fraud rate (1.7× local).`;
    alerts.push({
      severity: 'Medium',
      rule_code: 'DIST_OUTLIER',
      title: 'Long-distance provider claim (500+ mi)',
      description: distDetail,
    });
  }
  total += distPts;
  factors.push({
    code: 'DISTANCE_ANOMALY',
    label: 'Patient-Provider Distance',
    points: distPts,
    maxPoints: 10,
    severity: distPts >= 9 ? 'medium' : 'low',
    detail: distDetail,
  });

  // 7. Duplicate Claim / Patient Velocity (max 6)
  let dupPts = 0;
  let dupDetail = 'No duplicate Claim ID collision detected.';
  if (isDuplicate) {
    dupPts = 6;
    dupDetail = 'Duplicate Claim_ID detected in the Kaggle dataset — potential double-billing submission.';
    alerts.push({
      severity: 'Critical',
      rule_code: 'DUP_CLAIM_ID',
      title: 'Duplicate Claim ID collision',
      description: dupDetail,
    });
  } else if (prevPatientClaims >= 2) {
    dupPts = 4;
    dupDetail = `${prevPatientClaims} prior claim(s) recorded for this patient policy.`;
  }
  total += dupPts;
  factors.push({
    code: 'DUPLICATE_VELOCITY',
    label: 'Duplicate & Velocity Check',
    points: dupPts,
    maxPoints: 6,
    severity: isDuplicate ? 'critical' : dupPts > 0 ? 'medium' : 'low',
    detail: dupDetail,
  });

  // 8. Late Submission & Provider Flag History (max 4)
  let histPts = 0;
  const histNotes = [];
  if (submittedLate) {
    histPts += 2;
    histNotes.push('Claim was submitted late past standard filing window.');
  }
  if (providerFlagRate >= 35) {
    histPts += 2;
    histNotes.push(`Provider historical fraud rate is elevated (${providerFlagRate.toFixed(1)}%).`);
  }
  const histDetail = histNotes.length
    ? histNotes.join(' ')
    : 'Filed on time with a normal provider history.';
  total += histPts;
  factors.push({
    code: 'FILING_HISTORY',
    label: 'Filing Timing & History',
    points: histPts,
    maxPoints: 4,
    severity: histPts >= 3 ? 'medium' : 'low',
    detail: histDetail,
  });

  const score = Math.max(0, Math.min(100, Math.round(total)));
  const level = getRiskLevel(score);
  const recommendation = getRecommendation(level);

  return {
    score,
    level,
    recommendation,
    factors,
    alerts,
    benchmark: SERVICE_BENCHMARKS[serviceType] || SERVICE_BENCHMARKS.Outpatient,
  };
}

module.exports = {
  SERVICE_BENCHMARKS,
  HIGH_RISK_SPECIALTIES,
  assessClaimRisk,
  getRiskLevel,
};
