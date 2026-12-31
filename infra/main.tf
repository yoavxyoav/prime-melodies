terraform {
  required_version = ">= 1.6"

  required_providers {
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.7"
    }
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [var.personal_aws_account_id]
}

variable "personal_aws_account_id" {
  description = "Account ID of the owner's personal AWS account."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{12}$", var.personal_aws_account_id))
    error_message = "Use the 12-digit personal AWS account ID."
  }
}

variable "initial_invite_email" {
  description = "Email address that receives the initial Cognito invitation."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$", var.initial_invite_email))
    error_message = "Use a valid email address for the initial invitation."
  }
}

locals {
  name             = "prime-melodies"
  site_prefix      = "site"
  sign_in_path     = "/parseauth"
  refresh_path     = "/refreshauth"
  sign_out_path    = "/signout"
  sign_out_landing = "/"
  oauth_scopes     = ["openid", "email", "profile"]

  auth_routes = {
    (local.sign_in_path)  = "ParseAuthHandler"
    (local.refresh_path)  = "RefreshAuthHandler"
    (local.sign_out_path) = "SignOutHandler"
  }
}

data "aws_serverlessapplicationrepository_application" "auth" {
  application_id   = "arn:aws:serverlessrepo:us-east-1:520945424137:applications/cloudfront-authorization-at-edge"
  semantic_version = "2.3.2"
}

resource "aws_serverlessapplicationrepository_cloudformation_stack" "auth" {
  name             = "${local.name}-auth"
  application_id   = data.aws_serverlessapplicationrepository_application.auth.application_id
  semantic_version = data.aws_serverlessapplicationrepository_application.auth.semantic_version
  capabilities     = data.aws_serverlessapplicationrepository_application.auth.required_capabilities

  parameters = {
    CreateCloudFrontDistribution = "false"
    EnableSPAMode                = "false"
    ResourceSuffix               = local.name
    RedirectPathSignIn           = local.sign_in_path
    RedirectPathAuthRefresh      = local.refresh_path
    RedirectPathSignOut          = local.sign_out_landing
    SignOutUrl                   = local.sign_out_path
    OAuthScopes                  = join(",", local.oauth_scopes)
    LogLevel                     = "none"
    # The sample's CSP blocks the app's inline scripts, workers, and external fetches.
    HttpHeaders = jsonencode({
      "Strict-Transport-Security" = "max-age=31536000"
      "X-Content-Type-Options"    = "nosniff"
    })
  }
}

resource "aws_s3_bucket" "site" {
  bucket_prefix = "${local.name}-"
}

resource "aws_s3_bucket_ownership_controls" "site" {
  bucket = aws_s3_bucket.site.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket = aws_s3_bucket.site.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = local.name
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_cloudfront_cache_policy" "site" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "auth" {
  name = "Managed-CachingDisabled"
}

resource "aws_cloudfront_response_headers_policy" "site" {
  name = "${local.name}-private"

  custom_headers_config {
    items {
      header   = "Cache-Control"
      value    = "private, no-store"
      override = true
    }
  }
}

resource "aws_cloudfront_distribution" "site" {
  comment         = local.name
  enabled         = true
  is_ipv6_enabled = true
  # The public entry function handles /. /index.html stays on the Cognito behavior.

  origin {
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id                = "demo"
    origin_path              = "/${local.site_prefix}/try"
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  origin {
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id                = "site"
    origin_path              = "/${local.site_prefix}"
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  # The published auth handlers respond at the edge. A fallthrough gets an
  # unsigned S3 request, which the private bucket denies.
  origin {
    domain_name = aws_s3_bucket.site.bucket_regional_domain_name
    origin_id   = "auth"

    s3_origin_config {
      origin_access_identity = ""
    }
  }

  origin {
    domain_name              = trimsuffix(trimprefix(aws_lambda_function_url.primus.function_url, "https://"), "/")
    origin_id                = "primus"
    origin_access_control_id = aws_cloudfront_origin_access_control.primus.id
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 120
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/api/ai-*"
    target_origin_id         = "primus"
    viewer_protocol_policy   = "https-only"
    allowed_methods          = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.auth.id
    origin_request_policy_id = aws_cloudfront_origin_request_policy.primus.id
    lambda_function_association {
      event_type = "viewer-request"
      lambda_arn = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["CheckAuthHandler"]
    }
  }

  default_cache_behavior {
    target_origin_id           = "site"
    viewer_protocol_policy     = "https-only"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.site.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id

    lambda_function_association {
      event_type = "viewer-request"
      lambda_arn = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["CheckAuthHandler"]
    }

    lambda_function_association {
      event_type = "origin-response"
      lambda_arn = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["HttpHeadersHandler"]
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = ["/", "/try", "/try/*"]

    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "demo"
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.auth.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.demo.arn
      }
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.auth_routes

    content {
      path_pattern           = ordered_cache_behavior.key
      target_origin_id       = "auth"
      viewer_protocol_policy = "https-only"
      allowed_methods        = ["GET", "HEAD"]
      cached_methods         = ["GET", "HEAD"]
      cache_policy_id        = data.aws_cloudfront_cache_policy.auth.id

      lambda_function_association {
        event_type = "viewer-request"
        lambda_arn = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs[ordered_cache_behavior.value]
      }
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = aws_lambda_function.guest_pass

    content {
      path_pattern           = "/invite/"
      target_origin_id       = "auth"
      viewer_protocol_policy = "https-only"
      allowed_methods        = ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]
      cached_methods         = ["GET", "HEAD"]
      cache_policy_id        = data.aws_cloudfront_cache_policy.auth.id

      lambda_function_association {
        event_type   = "viewer-request"
        lambda_arn   = ordered_cache_behavior.value.qualified_arn
        include_body = true
      }
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = aws_cloudfront_key_group.guest_pass

    content {
      path_pattern               = "/guest/*"
      target_origin_id           = "site"
      viewer_protocol_policy     = "https-only"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.site.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.site.id
      trusted_key_groups         = [ordered_cache_behavior.value.id]

      lambda_function_association {
        event_type = "origin-request"
        lambda_arn = aws_lambda_function.guest_pass[ordered_cache_behavior.key].qualified_arn
      }
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket     = aws_s3_bucket.site.id
  depends_on = [aws_s3_bucket_public_access_block.site]

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.site.arn}/${local.site_prefix}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
    }]
  })
}

# The CloudFront hostname is only known after creation. Use the published
# stack's callback updater once the distribution exists.
resource "aws_cloudformation_stack" "cognito_callbacks" {
  name = "${local.name}-cognito-callbacks"

  template_body = jsonencode({
    AWSTemplateFormatVersion = "2010-09-09"
    Resources = {
      CognitoCallbacks = {
        Type = "Custom::UserPoolClientUpdate"
        Properties = {
          ServiceToken                     = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["UserPoolClientUpdateHandler"]
          UserPoolArn                      = "arn:aws:cognito-idp:us-east-1:${var.personal_aws_account_id}:userpool/${aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["UserPoolId"]}"
          UserPoolClientId                 = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["ClientId"]
          CloudFrontDistributionDomainName = aws_cloudfront_distribution.site.domain_name
          OAuthScopes                      = local.oauth_scopes
          RedirectPathSignIn               = local.sign_in_path
          RedirectPathSignOut              = local.sign_out_landing
          AlternateDomainNames             = []
        }
      }
    }
  })
}

resource "aws_cognito_user" "initial" {
  user_pool_id             = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["UserPoolId"]
  username                 = var.initial_invite_email
  desired_delivery_mediums = ["EMAIL"]

  attributes = {
    email          = var.initial_invite_email
    email_verified = "true"
  }

  depends_on = [aws_cloudformation_stack.cognito_callbacks, aws_s3_bucket_policy.site]
}

output "site_url" {
  value = "https://${aws_cloudfront_distribution.site.domain_name}"
}

output "site_bucket" {
  value = aws_s3_bucket.site.id
}

output "distribution_id" {
  value = aws_cloudfront_distribution.site.id
}

output "user_pool_id" {
  value = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["UserPoolId"]
}
