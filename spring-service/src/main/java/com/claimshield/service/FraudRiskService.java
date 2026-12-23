package com.claimshield.service;

import com.claimshield.model.ClaimRecord;
import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Calibrated 8-factor Fraud Risk Scoring + Logistic ML formula matching
 * the ClaimShield Kaggle synthetic_health_claims.csv dataset (20,100 claims).
 */
@Service
public class FraudRiskService {

    private static final Set<String> HIGH_RISK_SPECIALTIES = Set.of("Cardiology", "Orthopedics");

    public Map<String, Object> score(ClaimRecord claim) {
        int score = 0;
        List<String> triggeredRules = new ArrayList<>();

        if ("Specialist Office".equalsIgnoreCase(claim.getProviderType())) {
            score += 20;
            triggeredRules.add("PROV_TYPE_SPEC (+20): Specialist Office exhibits 49.9% fraud rate");
        }
        if (HIGH_RISK_SPECIALTIES.contains(claim.getProviderSpecialty())) {
            score += 16;
            triggeredRules.add("SPEC_HIGH_RISK (+16): " + claim.getProviderSpecialty() + " carries ~46% fraud rate");
        }
        if (claim.getNumProcedures() >= 8) {
            score += 18;
            triggeredRules.add("PROC_COUNT_HIGH (+18): 8+ billed procedures (43.8% fraud rate)");
        } else if (claim.getNumProcedures() <= 2) {
            score += 6;
            triggeredRules.add("PROC_COUNT_LOW (+6): 1-2 procedures (26% fraud rate)");
        }

        double amt = claim.getBilledAmount();
        if (amt >= 500_000 && amt <= 1_500_000) {
            score += 15;
            triggeredRules.add("AMT_ANOMALY_BAND (+15): $500K-$1.5M peak fraud band");
        } else if (amt > 1_500_000) {
            score += 9;
            triggeredRules.add("AMT_HIGH (+9): High-value claim over $1.5M");
        }

        if ("Elective".equalsIgnoreCase(claim.getAdmissionType()) || "Urgent".equalsIgnoreCase(claim.getAdmissionType())) {
            score += 6;
            triggeredRules.add("ADMISSION_RISK (+6): Elective/Urgent admission (32.2% fraud rate)");
        }
        if (!"Inpatient".equalsIgnoreCase(claim.getServiceType()) && claim.getLengthOfStayDays() == 0) {
            score += 5;
            triggeredRules.add("NON_INPATIENT (+5): 0-day non-inpatient visit");
        }
        if (claim.getDistanceMiles() >= 500) {
            score += 10;
            triggeredRules.add("DIST_OUTLIER (+10): Patient-provider distance >= 500 miles");
        }
        if (claim.isDuplicateFlag()) {
            score += 6;
            triggeredRules.add("DUP_CLAIM_ID (+6): Potential duplicate submission");
        }
        if (claim.isSubmittedLate()) {
            score += 2;
            triggeredRules.add("LATE_FILING (+2): Claim submitted past filing window");
        }

        score = Math.min(100, Math.max(0, score));
        double logit = -2.35 + (score / 100.0) * 4.4;
        double mlProbability = Math.round((1.0 / (1.0 + Math.exp(-logit))) * 1000.0) / 10.0;

        String level = score >= 70 ? "Critical" : score >= 48 ? "High" : score >= 28 ? "Medium" : "Low";
        String rec = switch (level) {
            case "Critical" -> "Freeze payout and escalate immediately to Special Investigations Unit (SIU).";
            case "High" -> "Hold payout pending itemized procedure audit and provider verification.";
            case "Medium" -> "Route to secondary adjuster review.";
            default -> "Eligible for fast-track auto-adjudication.";
        };

        claim.setRiskScore(score);
        claim.setRiskLevel(level);
        claim.setMlProbability(mlProbability);
        claim.setRecommendation(rec);
        claim.setStatus(switch (level) {
            case "Critical" -> "Investigating";
            case "High" -> "Flagged";
            case "Medium" -> "Under Review";
            default -> "Approved";
        });

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("riskScore", score);
        result.put("riskLevel", level);
        result.put("mlFraudProbabilityPct", mlProbability);
        result.put("recommendation", rec);
        result.put("triggeredRules", triggeredRules);
        result.put("engine", "ClaimShield Spring Boot 3.3 / Java 17");
        return result;
    }
}
