/**
 * The invitations a member got by mail (migration 0252): the persistence seam
 * (the DB store in production, the in-memory one in unit tests). What is told
 * to whom is ./invites.ts's decision.
 */

export const INVITE_KINDS = ['invited', 'moved', 'cancelled'] as const
export type InviteKind = (typeof INVITE_KINDS)[number]

export type InviteRow = {
  id: string
  memberId: string
  uid: string
  recurrenceId: string
  sequence: number
  kind: InviteKind
  title: string
  organizer: { email: string; name: string | null }
  startsAt: Date
  endsAt: Date
  allDay: boolean
  rrule: string | null
  mailboxId: string
  messageId: string
  proposalId: string | null
  /** When it last changed in a way the member is told about. */
  changedAt: Date
  /** When that went to their devices. */
  pushedAt: Date | null
}

export type InviteStore = {
  get(memberId: string, uid: string, recurrenceId: string): Promise<InviteRow | null>
  /** False when the member already has this invitation (two mailboxes at once). */
  insert(row: InviteRow): Promise<boolean>
  /** Replaces the row if it is still at the sequence and kind `was` had; false when another mail changed it first. */
  replace(was: InviteRow, next: InviteRow): Promise<boolean>
  setProposal(id: string, proposalId: string): Promise<void>
  /** The invitation a proposal was made from (to answer its organiser); null for one found in a mail's words. */
  forProposal(proposalId: string): Promise<InviteRow | null>
  /** Claims the push of this change: true once, so no change is pushed twice. */
  claimPush(id: string, changedAt: Date, at: Date): Promise<boolean>
  /** Gives the claim back (the push failed; the job is retried). */
  releasePush(id: string, changedAt: Date): Promise<void>
  /** The member's invitations that changed since, newest first. */
  changedSince(memberId: string, since: Date): Promise<InviteRow[]>
}

export function memoryInviteStore(): InviteStore & { rows: Map<string, InviteRow> } {
  const rows = new Map<string, InviteRow>()
  const same = (r: InviteRow, changedAt: Date) => r.changedAt.getTime() === changedAt.getTime()
  const at = (id: string) => {
    const r = rows.get(id)
    if (!r) throw new Error(`calendar invite ${id} not found`)
    return r
  }
  const store: InviteStore = {
    async get(memberId, uid, recurrenceId) {
      const r = [...rows.values()].find((x) => x.memberId === memberId && x.uid === uid && x.recurrenceId === recurrenceId)
      return r ? { ...r } : null
    },
    async insert(row) {
      if (await store.get(row.memberId, row.uid, row.recurrenceId)) return false
      rows.set(row.id, { ...row })
      return true
    },
    async replace(was, next) {
      const r = at(was.id)
      if (r.sequence !== was.sequence || r.kind !== was.kind) return false
      rows.set(was.id, { ...next })
      return true
    },
    async setProposal(id, proposalId) {
      rows.set(id, { ...at(id), proposalId })
    },
    async forProposal(proposalId) {
      const r = [...rows.values()].find((x) => x.proposalId === proposalId)
      return r ? { ...r } : null
    },
    async claimPush(id, changedAt, when) {
      const r = at(id)
      if (!same(r, changedAt) || r.pushedAt) return false
      rows.set(id, { ...r, pushedAt: when })
      return true
    },
    async releasePush(id, changedAt) {
      const r = at(id)
      if (same(r, changedAt)) rows.set(id, { ...r, pushedAt: null })
    },
    async changedSince(memberId, since) {
      return [...rows.values()]
        .filter((r) => r.memberId === memberId && r.changedAt >= since)
        .sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime())
        .map((r) => ({ ...r }))
    },
  }
  return { ...store, rows }
}
