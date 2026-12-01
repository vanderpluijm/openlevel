import { createHmac, timingSafeEqual } from 'node:crypto'

export function proposalAccessToken(secret: string, proposalId: string, version: number): string {
  return createHmac('sha256', secret).update(`openlevel:proposal:${proposalId}:${version}`).digest('base64url')
}

export function verifyProposalAccessToken(
  secret: string,
  proposalId: string,
  version: number,
  provided: string,
): boolean {
  const expected = Buffer.from(proposalAccessToken(secret, proposalId, version))
  const actual = Buffer.from(provided)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function proposalPublicUrl(
  secret: string,
  proposal: { id: string; location_id: string; slug: string; public_token_version?: number },
): string {
  const token = proposalAccessToken(secret, proposal.id, proposal.public_token_version ?? 1)
  return `/api/public/proposals/${encodeURIComponent(proposal.location_id)}/${encodeURIComponent(proposal.slug)}/${token}`
}
