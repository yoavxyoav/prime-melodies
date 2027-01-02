#!/usr/bin/env bash
set -euo pipefail

: "${SITE_BUCKET:?Set SITE_BUCKET to the Terraform site_bucket output}"
: "${CLOUDFRONT_DISTRIBUTION_ID:?Set CLOUDFRONT_DISTRIBUTION_ID to the Terraform distribution_id output}"

cd "$(git rev-parse --show-toplevel)"
publish_dir=$(mktemp -d)
trap 'rm -rf -- "$publish_dir"' EXIT

# Fresh extraction timestamps let sync detect same-size edits across releases.
git archive HEAD -- index.html primus-score.mjs wav-encoder.js arrangement.js eurorack.css export-recorder.js scope-3d.js channel-rack.js wam-effects.js dw303-panel.html dw303.js vibe-host.js gm firmwares strudel walzer/tracks-view.js walzer/runtime walzer/engine walzer/notices \
  | tar -xm -C "$publish_dir"

python3 infra/build-free.py "$publish_dir"

destination="s3://$SITE_BUCKET/site/"
aws s3 sync "$publish_dir/" "$destination" --delete --no-follow-symlinks --only-show-errors \
  --exclude '*.wasm'
aws s3 sync "$publish_dir/" "$destination" --delete --no-follow-symlinks --only-show-errors \
  --exclude '*' --include '*.wasm' --content-type application/wasm

invalidation_id=$(aws cloudfront create-invalidation \
  --distribution-id "$CLOUDFRONT_DISTRIBUTION_ID" --paths '/*' \
  --query 'Invalidation.Id' --output text)
aws cloudfront wait invalidation-completed \
  --distribution-id "$CLOUDFRONT_DISTRIBUTION_ID" --id "$invalidation_id"
