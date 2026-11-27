# ooOS print automation

Pipeline: intake → rights and specification lock → cover concepts → interior layout → versioned preview → customer approval of both PDFs → printer-specific preflight → authorized dispatch → receipt and delivery tracking.

Cover: trim, spine based on printer-confirmed paper caliper and binding, bleed, barcode, licensed fonts/images, separate finishing layers where required. Interior: trim, margins, page count, embedded fonts, image resolution, page order, overflow and blank pages. CMYK/ICC and PDF/X requirements follow printer profile, not universal defaults.

Customer review: authenticated version-specific cover/interior approval, comments and revision requests; changed bytes invalidate approval. Render preview from final PDF. Record actor/time/hash. Store immutable files. Printer profile and quote must be confirmed; specification changes invalidate dispatch authorization.

Dispatch: server-side authenticated approval, recomputed hashes, actual preflight report, approved recipient, secure attachment or expiring link, idempotency key, durable outbox, retry with reconciliation, provider receipt and printer acknowledgment tracked separately. No actual sending or ordering without explicit authorization. Never treat email delivery as printer acceptance.

Implementation status: pure dispatch gate only; design generation, layout renderer, customer portal, PDF preflight, database, auth, outbox and mail transport not implemented. No deployment or external dispatch.
