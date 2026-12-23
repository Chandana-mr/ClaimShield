# ClaimShield — Health Insurance Claims & Fraud Risk Assessment System (Kaggle Edition)

Full-stack web application powered by **39,600 real Kaggle records** across 3 CSV datasets, stored in a local indexed SQLite database with a Node.js backend, authentication, custom light/dark theme switching, and generated dashboard backgrounds.

## Quick Start

```powershell
cd "C:\Users\Chaithanya H\.gemini\antigravity\scratch\claimshield"
npm start
```

Open `http://127.0.0.1:3456` in your browser. Zero external `npm install` packages required!

## Imported Kaggle Datasets (`data/` → `db/claimshield_kaggle.db`)

| Dataset File | Records | Purpose in App |
|---|---|---|
| `synthetic_health_claims.csv` | **20,100 claims** · **1,000 hospitals** | Main Claims Registry, Provider Directory, Fraud Alerts & 8-factor model evaluation (`Is_Fraudulent` ground truth) |
| `enhanced_health_insurance_claims.csv` | **4,500 claims** | Enhanced Claims Explorer (submission method, income, employment, status breakdown) |
| `healthinsurance.csv` | **15,000 profiles** | Health Benchmarks & Cohort Annual Claim Cost Estimator (age, BMI, smoker, diabetes, hereditary disease) |

## Calibrated 8-Factor Fraud Risk Engine (`lib/fraudEngine.js`)

Validated against all **20,100** labeled Kaggle rows (`threshold ≥ 48`):
- **Accuracy:** `76.07%` · **Precision:** `51.75%` · **Recall:** `59.71%` · **F1 Score:** `55.44%`

Real dataset signals modeled:
1. **Provider Type** — `Specialist Office` (`49.9%` fraud vs `~16.5%` baseline)
2. **Provider Specialty** — `Cardiology` / `Orthopedics` (`46.1%` vs `~17%`)
3. **Procedure Count** — `8–10 procedures` (`43.8%` vs `12.8%` for 3–7)
4. **Billing Amount Tier** — `$500K–$1.5M` anomaly band (`34.9%` vs `6.4%` under `$500K`)
5. **Admission & Service Context** — `Elective`/`Urgent` (`32.2%`) & non-inpatient (`27.0%`)
6. **Patient–Provider Distance** — `500+ miles` (`31.7%` vs `18.2%` local)
7. **Duplicate Claim ID / Patient Velocity**
8. **Late Filing & Hospital Fraud History**

## Demo Accounts

| Role | Email | Password | Policy / Staff ID |
|---|---|---|---|
| Admin / SIU Lead | `admin@claimshield.com` | `Admin@1234` | `CS-STAFF-001` |
| Claims Adjuster | `adjuster@claimshield.com` | `Adjuster@1234` | `CS-STAFF-014` |
| SIU Investigator | `siu@claimshield.com` | `Investigate@1234` | `CS-STAFF-022` |
| Policyholder | `maya.patel@example.com` | `Member@1234` | `XAI956194550` |
| Policyholder | `daniel.brooks@example.com` | `Member@1234` | `XAI215993963` |

## Key API Endpoints

- `POST /api/auth/register` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` · `PATCH /api/auth/profile`
- `GET /api/dashboard/summary`
- `GET /api/insights/datasets` (confusion matrix + fraud driver breakdowns + enhanced & health stats)
- `GET /api/claims` (paginated & filtered across 20,100 rows) · `POST /api/claims` · `GET /api/claims/:id` · `PATCH /api/claims/:id/review` · `DELETE /api/claims/:id`
- `GET /api/enhanced-claims` (paginated across 4,500 rows)
- `GET /api/health-profiles` (paginated across 15,000 rows) · `POST /api/health-profiles/estimate`
- `GET /api/providers` (search/filter across 1,000 hospitals)
- `POST /api/risk/simulate`
- `GET /api/alerts` · `PATCH /api/alerts/:id`
- `GET /api/audit-logs`
