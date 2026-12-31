locals {
  primus_parameter_prefix = "/${local.name}/primus/keys"
}

data "archive_file" "primus" {
  type        = "zip"
  output_path = "${path.module}/.primus.zip"

  dynamic "source" {
    for_each = {
      "primus_hosted.py"  = "${path.module}/primus_hosted.py"
      "primus_service.py" = "${path.module}/../primus_service.py"
      "primus_planner.py" = "${path.module}/../primus_planner.py"
      "chatgpt_auth.py"   = "${path.module}/../chatgpt_auth.py"
    }
    content {
      filename = source.key
      content  = file(source.value)
    }
  }
}

resource "aws_iam_role" "primus" {
  name = "${local.name}-primus"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy" "primus_keys" {
  role = aws_iam_role.primus.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter", "ssm:PutParameter", "ssm:DeleteParameter"]
      Resource = "arn:aws:ssm:us-east-1:${var.personal_aws_account_id}:parameter${local.primus_parameter_prefix}/*"
    }]
  })
}

resource "aws_lambda_function" "primus" {
  function_name    = "${local.name}-primus"
  role             = aws_iam_role.primus.arn
  handler          = "primus_hosted.handler"
  runtime          = "python3.13"
  filename         = data.archive_file.primus.output_path
  source_code_hash = data.archive_file.primus.output_base64sha256
  timeout          = 115
  memory_size      = 256

  environment {
    variables = {
      CLIENT_ID        = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["ClientId"]
      USER_POOL_ID     = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["UserPoolId"]
      PARAMETER_PREFIX = local.primus_parameter_prefix
    }
  }
}

resource "aws_lambda_function_url" "primus" {
  function_name      = aws_lambda_function.primus.function_name
  authorization_type = "AWS_IAM"
}

resource "aws_cloudfront_origin_access_control" "primus" {
  name                              = "${local.name}-primus"
  origin_access_control_origin_type = "lambda"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_lambda_permission" "primus_origin_url" {
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.primus.function_name
  principal              = "cloudfront.amazonaws.com"
  source_arn             = aws_cloudfront_distribution.site.arn
  function_url_auth_type = "AWS_IAM"
}

resource "aws_lambda_permission" "primus_origin_function" {
  action                   = "lambda:InvokeFunction"
  function_name            = aws_lambda_function.primus.function_name
  principal                = "cloudfront.amazonaws.com"
  source_arn               = aws_cloudfront_distribution.site.arn
  invoked_via_function_url = true
}

resource "aws_cloudfront_origin_request_policy" "primus" {
  name = "${local.name}-primus"
  cookies_config {
    cookie_behavior = "whitelist"
    cookies {
      items = ["CognitoIdentityServiceProvider.${aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["ClientId"]}.*"]
    }
  }
  headers_config {
    header_behavior = "whitelist"
    headers {
      items = ["Content-Type", "Sec-Fetch-Site", "x-amz-content-sha256"]
    }
  }
  query_strings_config { query_string_behavior = "none" }
}
