/**
 * AWS Lambda Serverless Claim Fraud Scorer.
 * Triggered by API Gateway, SQS claim ingestion queues, or S3 uploads.
 */
const HIGH_RISK_SPECIALTIES = new Set(['Cardiology', 'Orthopedics']);

export const handler = async (event) => {
  const claim = typeof event.body === 'string' ? JSON.parse(event.body) : (event.claim || event);
  let score = 0;
  const reasons = [];

  if (claim.provider_type === 'Specialist Office') { score += 20; reasons.push('Specialist Office (+20)'); }
  if (HIGH_RISK_SPECIALTIES.has(claim.provider_specialty)) { score += 16; reasons.push(`${claim.provider_specialty} (+16)`); }
  if (Number(claim.num_procedures) >= 8) { score += 18; reasons.push('8+ procedures (+18)'); }
  const amt = Number(claim.billed_amount) || 0;
  if (amt >= 500000 && amt <= 1500000) { score += 15; reasons.push('Peak $500K-$1.5M band (+15)'); }
  if (claim.admission_type === 'Elective' || claim.admission_type === 'Urgent') { score += 6; reasons.push('Elective/Urgent (+6)'); }
  if (Number(claim.distance_miles) >= 500) { score += 10; reasons.push('Distance >= 500 mi (+10)'); }
  if (claim.submitted_late) { score += 2; reasons.push('Late submission (+2)'); }

  score = Math.min(100, score);
  const risk_level = score >= 70 ? 'Critical' : score >= 48 ? 'High' : score >= 28 ? 'Medium' : 'Low';
  const probability_pct = Math.round((1 / (1 + Math.exp(-(-2.35 + (score / 100) * 4.4)))) * 1000) / 10;

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runtime: 'AWS Lambda Node.js 24',
      claim_number: claim.claim_number || 'EVENT',
      risk_score: score,
      risk_level,
      ml_probability_pct: probability_pct,
      reasons,
      scored_at: new Date().toISOString(),
    }),
  };
};
