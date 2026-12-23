# ClaimShield AWS Cloud Deployment Guide

## Architecture
- **Amazon ALB** routes `/` and `/api/*` → **ECS Fargate (Node.js Web + ML + AI Chatbot + ETL)**, and `/api/v1/*` → **ECS Fargate (Java 17 Spring Boot Microservice)**.
- **Amazon RDS PostgreSQL 16** stores claims for the Spring Boot service (`aws` profile).
- **Amazon S3 Data Lake** (AES-256 encrypted, versioned) stores Kaggle CSVs, `etl/output/warehouse_summary.json`, and `ml/models.json`.
- **AWS Lambda** (`aws/lambda/fraud-scorer.mjs`) provides event-driven serverless claim scoring.
- **Amazon Bedrock IAM Policy** is pre-attached to the ECS task role for managed GenAI models.
- **Amazon CloudWatch Logs** collects logs from both ECS services (30-day retention).

## Option 1: One-Command PowerShell Deploy (CloudFormation)
```powershell
cd "C:\Users\Chaithanya H\.gemini\antigravity\scratch\claimshield"
.\aws\deploy.ps1 -Region us-east-1 -Env prod -DbPassword "YourStrongPassword123!"
```

## Option 2: Terraform
```powershell
cd aws/terraform
terraform init
terraform apply -var="aws_region=us-east-1" -var="env=prod"
```

## Option 3: Local Docker Compose (Both Node + Spring Boot!)
```powershell
cd "C:\Users\Chaithanya H\.gemini\antigravity\scratch\claimshield"
docker compose up --build
```
- Web / ML / AI / ETL: `http://localhost:3456`
- Spring Boot Microservice: `http://localhost:8080/api/v1/health`
