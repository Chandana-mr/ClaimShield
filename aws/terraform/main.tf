terraform {
  required_version = ">= 1.6.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.60"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "env" {
  type    = string
  default = "prod"
}

resource "aws_ecr_repository" "web" {
  name                 = "claimshield-web-${var.env}"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration { scan_on_push = true }
}

resource "aws_ecr_repository" "spring" {
  name                 = "claimshield-spring-${var.env}"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration { scan_on_push = true }
}

resource "aws_s3_bucket" "datalake" {
  bucket_prefix = "claimshield-datalake-${var.env}-"
}

resource "aws_s3_bucket_server_side_encryption_configuration" "datalake" {
  bucket = aws_s3_bucket.datalake.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_ecs_cluster" "main" {
  name = "claimshield-${var.env}"
}

output "web_ecr_url" { value = aws_ecr_repository.web.repository_url }
output "spring_ecr_url" { value = aws_ecr_repository.spring.repository_url }
output "datalake_bucket" { value = aws_s3_bucket.datalake.bucket }
output "ecs_cluster_arn" { value = aws_ecs_cluster.main.arn }
