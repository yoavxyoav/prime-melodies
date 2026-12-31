variable "guest_pass_public_key_pem" {
  description = "RSA 2048 public key for account-free guest links. Null leaves guest links disabled."
  type        = string
  default     = null

  validation {
    condition     = var.guest_pass_public_key_pem == null || can(regex("^-----BEGIN PUBLIC KEY-----", var.guest_pass_public_key_pem))
    error_message = "Provide a PEM-encoded public key."
  }
}

resource "aws_cloudfront_public_key" "guest_pass" {
  count       = var.guest_pass_public_key_pem == null ? 0 : 1
  name        = "${local.name}-guest"
  encoded_key = var.guest_pass_public_key_pem
}

resource "aws_cloudfront_key_group" "guest_pass" {
  count = length(aws_cloudfront_public_key.guest_pass)
  name  = "${local.name}-guest"
  items = [aws_cloudfront_public_key.guest_pass[count.index].id]
}

resource "aws_iam_role" "guest_pass" {
  count = length(aws_cloudfront_public_key.guest_pass)
  name  = "${local.name}-guest-edge"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = ["lambda.amazonaws.com", "edgelambda.amazonaws.com"] }
    }]
  })
}

resource "aws_iam_role_policy_attachment" "guest_pass_logs" {
  count      = length(aws_iam_role.guest_pass)
  role       = aws_iam_role.guest_pass[count.index].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

data "archive_file" "guest_pass" {
  count       = length(aws_cloudfront_public_key.guest_pass)
  type        = "zip"
  output_path = "${path.module}/.guest-pass.zip"

  dynamic "source" {
    for_each = toset(["edge.js", "policy.cjs", "invite.html", "invite.js"])
    content {
      filename = source.value
      content  = file("${path.module}/guest-pass/${source.value}")
    }
  }

  source {
    filename = "config.json"
    content = jsonencode({
      keyId     = aws_cloudfront_public_key.guest_pass[count.index].id
      publicKey = var.guest_pass_public_key_pem
    })
  }
}

resource "aws_lambda_function" "guest_pass" {
  count            = length(aws_iam_role.guest_pass)
  function_name    = "${local.name}-guest-edge"
  role             = aws_iam_role.guest_pass[count.index].arn
  filename         = data.archive_file.guest_pass[count.index].output_path
  source_code_hash = data.archive_file.guest_pass[count.index].output_base64sha256
  handler          = "edge.handler"
  runtime          = "nodejs22.x"
  publish          = true

  depends_on = [aws_iam_role_policy_attachment.guest_pass_logs]
}

output "guest_pass_key_id" {
  value = one(aws_cloudfront_public_key.guest_pass[*].id)
}
