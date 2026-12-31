resource "aws_cloudfront_function" "demo" {
  name    = "${local.name}-demo-entry"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/demo-entry.js.tftpl", {
    public_assets = jsonencode([for path in split("\n", trimspace(file("${path.module}/free-assets.txt"))) : "/try/${path}"])
    client_id     = aws_serverlessapplicationrepository_cloudformation_stack.auth.outputs["ClientId"]
  })
}
