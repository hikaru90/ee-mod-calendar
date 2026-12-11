import { describe, expect, it, vi } from 'vitest'
import { TestLlmNotConfiguredError } from 'eigen-sdk/official/test-kernel'
import { queueScan, runScanJob, scanHolder, SCAN_WORK, type StoredMailRef } from './mail-scan'

const personal = (folder = 'inbox'): StoredMailRef => ({ messageId: 'm-1', mailbox: { id: 'b-1', kind: 'personal', ownerUserId: 'ana' }, folder, calendarPart: false })

describe('which stored mail is read for appointments', () => {
  it('mail in the Inbox of a personal mailbox, for its holder', () => {
    expect(scanHolder(personal())).toBe('ana')
  })

  it('not spam or sent mail, not a shared mailbox, not a personal one without a holder', () => {
    expect(scanHolder(personal('spam'))).toBeNull()
    expect(scanHolder(personal('sent'))).toBeNull()
    expect(scanHolder({ ...personal(), mailbox: { id: 'b-2', kind: 'shared', ownerUserId: null } })).toBeNull()
    expect(scanHolder({ ...personal(), mailbox: { id: 'b-3', kind: 'personal', ownerUserId: null } })).toBeNull()
  })
})

describe('queueing the reading (the ingest hook)', () => {
  it('queues one job per mail for the holder, deduped by the mail', async () => {
    const enqueue = vi.fn(async () => {})
    expect(await queueScan({ pluginOn: async () => true, enqueue, readers: async () => [] }, personal())).toBe(true)
    expect(enqueue).toHaveBeenCalledWith({ userId: 'ana', dedupeKey: 'calendar-proposal:m-1', payload: { messageId: 'm-1', calendarPart: false } })
  })

  it('a mail with a calendar part: everyone who reads the mailbox, shared ones included; not from spam', async () => {
    const enqueue = vi.fn(async (_job: { userId: string }) => {})
    const readers = async () => ['ana', 'ben']
    const shared = { ...personal(), mailbox: { id: 'b-2', kind: 'shared' as const, ownerUserId: null }, calendarPart: true }
    expect(await queueScan({ pluginOn: async () => true, enqueue, readers }, shared)).toBe(true)
    expect(enqueue.mock.calls.map(([j]) => j.userId)).toEqual(['ana', 'ben'])
    expect(await queueScan({ pluginOn: async () => true, enqueue, readers }, { ...shared, folder: 'spam' })).toBe(false)
    expect(await queueScan({ pluginOn: async () => true, enqueue, readers }, { ...shared, calendarPart: false })).toBe(false)
    expect(enqueue).toHaveBeenCalledTimes(2)
  })

  it('queues nothing while Calendar is switched off, or for mail that isn’t read', async () => {
    const enqueue = vi.fn(async () => {})
    const pluginOn = vi.fn(async () => false)
    expect(await queueScan({ pluginOn, enqueue, readers: async () => [] }, personal())).toBe(false)
    expect(pluginOn).toHaveBeenCalledWith('calendar', SCAN_WORK)
    expect(await queueScan({ pluginOn: async () => true, enqueue, readers: async () => [] }, personal('spam'))).toBe(false)
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe('running a queued reading', () => {
  const invitation = async () => 'none' as const

  it('an invitation is read from its calendar part; the text is read only without one', async () => {
    const scan = vi.fn(async () => 'filed' as const)
    const withPart = { userId: 'ana', payload: { messageId: 'm-1', calendarPart: true } }
    const d = { pluginOn: async () => true, scan, log: () => {} }
    expect(await runScanJob({ ...d, invitation: async () => 'told' }, withPart)).toBe('told')
    expect(scan).not.toHaveBeenCalled()
    expect(await runScanJob({ ...d, invitation }, withPart)).toBe('filed')
  })

  const job = { userId: 'ana', payload: { messageId: 'm-1' } }

  it('reads the mail as its holder', async () => {
    const scan = vi.fn(async () => 'filed' as const)
    expect(await runScanJob({ invitation, pluginOn: async () => true, scan, log: () => {} }, job)).toBe('filed')
    expect(scan).toHaveBeenCalledWith({ userId: 'ana', messageId: 'm-1' })
  })

  it('skips while Calendar is switched off (the gateway is never asked)', async () => {
    const scan = vi.fn(async () => 'filed' as const)
    expect(await runScanJob({ invitation, pluginOn: async () => false, scan, log: () => {} }, job)).toBe('plugin_off')
    expect(scan).not.toHaveBeenCalled()
  })

  it('no company AI provider: done with one log line (ids only), not retried', async () => {
    const lines: unknown[] = []
    const scan = vi.fn(async () => {
      throw new TestLlmNotConfiguredError('no provider')
    })
    expect(await runScanJob({ invitation, pluginOn: async () => true, scan, log: (...a) => void lines.push(a) }, job)).toBe('no_provider')
    expect(lines).toEqual([['[calendar] no company AI provider: a received mail was not read for appointments', { messageId: 'm-1' }]])
  })

  it('any other failure throws (the queue retries); a payload without a mail fails loud', async () => {
    const scan = vi.fn(async () => {
      throw new Error('gateway 500')
    })
    await expect(runScanJob({ invitation, pluginOn: async () => true, scan, log: () => {} }, job)).rejects.toThrow('gateway 500')
    await expect(runScanJob({ invitation, pluginOn: async () => true, scan, log: () => {} }, { userId: 'ana', payload: {} })).rejects.toThrow(/messageId/)
  })
})
