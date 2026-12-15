# Template runtime profiles (builder guide)

A Space Template can say which pre-configured software its Projects run on, for example a "video editing" template whose Project container already has the tools. Flag: `TEMPLATE_RUNTIME_PROFILE_ENABLED` (Spaces worker, default `"false"`). With the flag off nothing below is read: export refuses a `runtime` declaration, activation ignores one.

## Declare it

Per Project in the template (export option `runtimeProfiles`, keyed by Project id, or `project.runtime` in the blueprint):

```json
{ "runtime": { "imageProfile": "video-editing", "sizeProfile": "standard-2", "required": true } }
```

- `imageProfile`: the id of an operator-approved Project image profile. `base` is always available (ffmpeg and poppler preinstalled). Other ids exist only when an operator has pinned a reviewed Cloudflare registry image in `CONTAINER_IMAGE_REGISTRY` with a `projectRuntime` entry (binding `DYNAMIC_SANDBOX`, `durable_object` scheduling, immutable digest, network `none`) and that digest is deployed. Ask the operator to approve your image; you cannot supply a digest.
- `sizeProfile` (optional): `lite`, `standard-1` ... `standard-4`. Omitted, publish fills in the image's minimum size. A size below the image minimum is refused.
- `required` (default `true`): if the buyer's plan cannot run it, activation is refused. With `false`, activation continues on the default runtime and tells the buyer why.

`packages`, `setup`, `image`, `digest` and similar fields are rejected. Installing software at first start is deliberately not offered: it would run builder-chosen commands inside the buyer's persistent workspace with no review, and it is image-local state that a replacement or restore loses. The safe route is an operator-approved image (above).

## What happens

1. Publish (export): the image id must be an eligible approved profile or the export fails with `template_runtime_image_not_approved`; a too-small size fails with `template_runtime_size_below_image_minimum`.
2. Listing: shows the Project, image profile, size, the lowest plan that can run it and the allocation credits per hour while running ("needs the business plan or higher, about N credits per hour"). The numbers come from `@naelao/entitlements`, the same table the allocation meter uses.
3. Activation preview shows the buyer's own admission result for this plan. Activation first admits every declared runtime: a required runtime that the plan cannot run returns `402 template_runtime_plan_required`, one whose image is no longer approved returns `422 template_runtime_profile_unavailable`, and nothing is created.
4. After the Project exists, activation selects the image and size through the existing owner route `PUT .../main-runtime-profile` (plan, image and size checks plus audit, version 0). The Project still has exactly one DynamicSandboxDO container; the existing allocation admission, capacity reservation and per-runtime meter bill the selected size. If the selection call fails the Project stays on the default runtime and the response says `retry_required`; the owner can choose the profile in Project settings.

A template never creates spend: the credits per hour are an upper-bound tariff estimate shown before activation, and billing starts only when the Project's runtime allocates.
