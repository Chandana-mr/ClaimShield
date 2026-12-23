param(
  [string]$Region = "us-east-1",
  [string]$Env = "prod",
  [Parameter(Mandatory=$true)][string]$DbPassword
)

$ErrorActionPreference = "Stop"
$AccountId = (aws sts get-caller-identity --query Account --output text).Trim()
$WebRepo = "$AccountId.dkr.ecr.$Region.amazonaws.com/claimshield-web-$Env"
$SpringRepo = "$AccountId.dkr.ecr.$Region.amazonaws.com/claimshield-spring-$Env"

Write-Host "1/4 Logging into Amazon ECR ($Region)..."
aws ecr get-login-password --region $Region | docker login --username AWS --password-stdin "$AccountId.dkr.ecr.$Region.amazonaws.com"

Write-Host "2/4 Ensuring ECR repositories exist..."
aws ecr describe-repositories --repository-names "claimshield-web-$Env" --region $Region 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { aws ecr create-repository --repository-name "claimshield-web-$Env" --region $Region | Out-Null }
aws ecr describe-repositories --repository-names "claimshield-spring-$Env" --region $Region 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { aws ecr create-repository --repository-name "claimshield-spring-$Env" --region $Region | Out-Null }

Write-Host "3/4 Building & pushing Docker images..."
docker build -t "${WebRepo}:latest" .
docker push "${WebRepo}:latest"
docker build -t "${SpringRepo}:latest" ./spring-service
docker push "${SpringRepo}:latest"

Write-Host "4/4 Deploying AWS CloudFormation stack..."
aws cloudformation deploy `
  --template-file aws/template.yaml `
  --stack-name "claimshield-$Env" `
  --region $Region `
  --capabilities CAPABILITY_IAM `
  --parameter-overrides EnvironmentName=$Env WebImageUri="${WebRepo}:latest" SpringImageUri="${SpringRepo}:latest" DbMasterPassword=$DbPassword

Write-Host "Deployment complete! Fetching outputs..."
aws cloudformation describe-stacks --stack-name "claimshield-$Env" --region $Region --query "Stacks[0].Outputs" --output table
