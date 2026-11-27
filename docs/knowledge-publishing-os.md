# ooOS — Knowledge Publishing

Status: proposed integration; not implemented or deployed. 2026-11-28 KST.

## Scope
Extend the existing publishing workspace, not a separate service. Preserve existing manuscript, editing, layout, preflight, PDF/EPUB and design-reference workflows.

## Workflow
Enterprise project → consent and access scope → expert interview/transcript → source-linked knowledge outline → draft manual → SME factual approval → existing layout/preflight → approved PDF/EPUB → revision history.

## MVP requirements
- Project types: training manual, technical handbook, founder history, onboarding guide.
- Store source references per factual claim; flag unsupported claims; never invent missing steps.
- Tenant isolation and role-based access must be verified before real enterprise data is accepted. No public sharing by default. No external AI transfer without approved policy.
- Reuse existing export and design modules; do not duplicate the publishing engine.
- Approval gate before publication; preserve original source and revision history.

## Pilot hypotheses
KRW 990,000 (tax treatment to be agreed), one interview, one topic, up to 20 pages, one review round. No payment or external outreach without approval. Seven-day experiment: five firms, two concrete consultations, one written purchase intent; sample creation <=2 hours; founder research time <=5 hours; incremental cash spend zero. Stop if no purchase intent or repeated manual work prevents scalable quality.

## Acceptance tests before merge
Verify actual route and auth, existing publication regression, cross-tenant isolation, source traceability, factual approval gate, PDF/EPUB export, mobile layout and direct URL refresh. No production deployment until authorized. This specification does not claim functional implementation.
