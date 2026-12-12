variable "existing_github_oidc_provider_arn" {
  description = "ARN of the account's GitHub OIDC provider. Leave null to create it."
  type        = string
  default     = null
}

locals {
  github_oidc_issuer = "token.actions.githubusercontent.com"
}

resource "aws_iam_openid_connect_provider" "github" {
  count = var.existing_github_oidc_provider_arn == null ? 1 : 0

  url            = "https://${local.github_oidc_issuer}"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "github_deploy" {
  name = "${local.name}-github-deploy"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = "sts:AssumeRoleWithWebIdentity"
      Principal = {
        Federated = var.existing_github_oidc_provider_arn == null ? aws_iam_openid_connect_provider.github[0].arn : var.existing_github_oidc_provider_arn
      }
      Condition = {
        StringEquals = {
          "${local.github_oidc_issuer}:aud" = "sts.amazonaws.com"
          # GitHub's immutable subject includes both the owner ID and repository ID.
          "${local.github_oidc_issuer}:sub" = "repo:yoavxyoav@4323333/prime-melodies@1476862381:ref:refs/heads/main"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "github_deploy" {
  name = "publish-site"
  role = aws_iam_role.github_deploy.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = aws_s3_bucket.site.arn
        Condition = { StringEquals = { "s3:prefix" = "${local.site_prefix}/" } }
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"]
        Resource = "${aws_s3_bucket.site.arn}/${local.site_prefix}/*"
      },
      {
        Effect   = "Allow"
        Action   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
        Resource = aws_cloudfront_distribution.site.arn
      }
    ]
  })
}

output "deploy_role_arn" {
  value = aws_iam_role.github_deploy.arn
}
