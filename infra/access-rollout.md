# Prime Melodies access rollout

The full synth is live on AWS behind Cognito. The next release adds a public demo and an expiring guest link. Account-based access and paid features follow the same capability model.

## Access model

| Access | How it starts | What it grants | When it ends |
| --- | --- | --- | --- |
| Public demo | Open `/` or `/try/` | The same synth panel and engine, with restricted modules visible and marked for sign-in | Available without an account |
| Guest link | Open an owner-issued link | The full playing experience, with local patch saving and export | At the deadline set when the link is issued |
| Free account | Create and verify a Cognito account | The features selected for the free tier | When the account is disabled |
| Friend account | Owner grants access to a Cognito account | Complimentary access to all player features | When revoked or at an optional end date |
| Paid account | Subscribe through Stripe | The capabilities in the plan and add-ons | When the relevant paid entitlement ends |
| Owner | Sign in to the designated Cognito account | All player features and the ability to manage access | When the owner role is reassigned |

The guest link and browser session share a single deadline. The initial design allows repeated opens of the link until that deadline. Anyone holding a valid link can use it, so treat it as a credential when sharing it.

## 1. Publish the demo

- Serve `/try/` on the existing CloudFront hostname. Generate the public edition from the studio HTML and publish the assets in `free-assets.txt` beneath its own origin prefix. Keep locked controls in place, dim them, and offer sign-in. The free edition includes the built-in synth, sequencer, drums, effects, three sampled programs and WAV export up to 30 seconds.
- Put **Create a free account** and **Sign in** on the first account-only action a visitor selects. Keep the current patch in the browser and resume that action after sign-in. During the invite-only pilot, the prompt can offer sign-in and access by invitation.
- Keep the mobile experience playable on arrival. Review the exact voice, instruments, and free features before making the demo public.

## 2. Add account-free guest links

1. Give the owner a local command that uses an owner-held signing key to issue a guest link with an absolute expiry. The link opens a small public `/invite/` page. Keep the signed guest credential in the URL fragment so it stays out of the page request.
2. Have the page send the credential to the claim endpoint. The endpoint validates the signature, site and deadline with the configured public key, then issues secure, HTTP-only CloudFront signed cookies scoped to `/guest/` and to the same deadline. This reusable link design needs no grant database. Keep the private key outside Terraform and Git. [CloudFront signed cookie policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-setting-signed-cookie-custom-policy.html)
3. Serve the full app under `/guest/` using a CloudFront behavior that requires those signed cookies. Use an origin-request rewrite to reuse the existing private synth files. Keep the Cognito viewer-request check on the existing app routes. Verify the protected guest path end to end before enabling it on the live distribution. [CloudFront signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-cookies.html) · [CloudFront origin-request events](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/lambda-cloudfront-trigger-events.html)
4. Show the deadline in the guest interface. Guests can use the existing patch export before access ends. Keep guest browser saves separate from signed-in libraries. An active tab may already have downloaded its assets, so AWS enforces the deadline on new protected requests while the app handles the on-screen transition. The guest draft returns visitors to the invitation screen at expiry. It can send them to `/try/` once the demo is available.

The Terraform draft enables these routes when `guest_pass_public_key_pem` is set. After deploying the reviewed configuration, use the `guest_pass_key_id` output and the matching private key to issue a link.

```sh
node infra/guest-pass/issue.cjs SITE_URL KEY_ID PRIVATE_KEY_PEM 30
```

## 3. Add account permissions and preset sync

- Use Cognito to identify the owner, friends, and registered users. Keep date-limited friend permissions on a grant attached to the Cognito account. Check the deadline when authorizing features that require it.
- Review the branded [Cognito invitation](cognito-invitation.html) before sending more account invitations.
- Reuse the local sounds, patterns, and patches JSON format for a private S3 library keyed by Cognito user ID. Save locally first and sync through an authenticated endpoint. Show pending sync when an upload fails. Use revision checks to preserve edits made from two devices.
- Enable self-signup once the free account can reach only its intended features and downloads. Verify that a guest can use the full synth without entering Cognito and that a free account can sign up from the relevant demo control. [Cognito self-registration](https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-admin-create-user-policy.html)

## 4. Add paid capabilities

Define the plans, prices, and included capabilities before configuring Stripe. Link each Stripe customer to their Cognito user. Process verified Stripe events and make the relevant AWS endpoints enforce those entitlements. Keep complimentary friend grants independent of Stripe updates so a cancellation preserves gifted access. [Stripe Entitlements](https://docs.stripe.com/billing/entitlements) · [Stripe subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks)

## Acceptance checks before launch

- A visitor plays the demo, selects an account-only feature, and returns from sign-in to the same patch and action.
- A guest opens a valid link in a private window, plays the full synth, loads sounds and firmware, and saves or exports a local patch. Refreshing preserves the original deadline.
- Expired links produce no guest session. Requests for protected HTML, audio assets, firmware, and JavaScript fail once the deadline passes, including requests for files CloudFront has cached.
- A friend can sign in as usual after a guest link expires. A free account sees only its designated capabilities. A Stripe cancellation preserves a complimentary grant.
- The owner reviews the Terraform plan and the app changes before production deployment.
