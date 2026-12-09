# WhatsApp flight alerts

Spotlight submits operational WhatsApp messages directly to Meta Cloud API. New flight events use the existing global and project contact lists; only add contacts who opted in to receive these updates. The email and SMS paths are unchanged. The connectivity test template is separate and never used for automatic flight messages.

| Event | Meta template | Delivery |
| --- | --- | --- |
| Billboard marked flighted | `spotlight_billboard_flight_confirmed` | One per billboard and recipient; includes site, dimensions, vendor, start, duration and expiry in East Africa Time |
| Flighted billboard with an uploaded photo | `spotlight_billboard_flight_photo` | Replaces the text confirmation for that event, not a second message |
| Billboard marked deflighted | `spotlight_billboard_removal_confirmed` | One per billboard and recipient; confirms removal time |
| Daily removal reminder | `spotlight_billboard_expiry_digest` | One per project and recipient, includes due-today and upcoming counts |
| Daily overdue reminder | `spotlight_billboard_overdue_digest` | Replaces that day's project expiry digest when there are overdue removals; repeats daily if still flighted |

WhatsApp dispatch requires the connected **Spotlight OOH** display name to be approved and each exact template to be approved as **Utility**. An unapproved or reclassified template cannot fall back to a Marketing or free-form message. An uploaded JPG or PNG is transferred privately to Meta and referenced by its media ID; the app never makes the asset photo public or sends private Drive links. If an attachment cannot be used before sending, Spotlight tries the approved text variant only.

Check each result in **Operations → Message delivery → WhatsApp**. Accepted is not Delivered; Spotlight records delivered/read only from a validated Meta callback for the job. Failures before approval are visible in the delivery log and do not trigger a bulk backfill when approval clears. Do not replay the connectivity test batch or retry accepted messages simply because a receipt is late.

The five review payloads are defined in [whatsapp-utility-templates.json](../app/whatsapp-utility-templates.json). Review examples use fictional data. When editing wording, coordinate the deployed manifest with Meta's approved template rather than editing production only.
