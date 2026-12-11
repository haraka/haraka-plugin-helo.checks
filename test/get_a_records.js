import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

import * as net_utils from '@haraka/net-utils'
import { dns } from '@haraka/test-fixtures'

import { setup } from './_setup.js'

describe('get_a_records', () => {
  let plugin, fakeDns, restoreDns

  before(async () => {
    fakeDns = await dns.start({
      'mail.example.com': { a: ['198.51.100.10'] },
      'six.example.com': { aaaa: ['2001:db8::1'] },
      'broken.example': { rcode: 'SERVFAIL' },
      'refused.example': { rcode: 'REFUSED' },
    })
    restoreDns = fakeDns.patch(net_utils)
  })

  after(async () => {
    restoreDns()
    await fakeDns.close()
  })

  beforeEach(async () => {
    ;({ plugin } = await setup())
  })

  it('throws NOTFOUND for a single-label hostname (no dot)', async () => {
    await assert.rejects(() => plugin.get_a_records('localhost'), {
      message: 'invalid hostname',
    })
  })

  it('resolves a host with A records', async () => {
    const ips = await plugin.get_a_records('mail.example.com')
    assert.ok(ips.includes('198.51.100.10'))
  })

  it('resolves a host with AAAA records', async () => {
    const ips = await plugin.get_a_records('six.example.com')
    assert.ok(ips.some((ip) => ip.includes(':')))
  })

  it('returns [] for a host that only yields tolerated DNS failures', async () => {
    // broken.example -> SERVFAIL, a tolerated "no forward DNS" code
    const ips = await plugin.get_a_records('broken.example')
    assert.deepEqual(ips, [])
  })

  it('rethrows a fatal lookup error (with its code) when no addrs found', async () => {
    await assert.rejects(() => plugin.get_a_records('refused.example'), {
      code: 'EREFUSED',
    })
  })

  it('appends a trailing dot to bypass /etc/resolv.conf search', async (t) => {
    const resolver = net_utils.getDnsResolver()
    const seen = []
    const record = async (host) => {
      seen.push(host)
      return []
    }
    t.mock.method(resolver, 'resolve4', record)
    t.mock.method(resolver, 'resolve6', record)
    await plugin.get_a_records('mail.example.com')
    await plugin.get_a_records('already.example.')
    assert.deepEqual(seen, [
      'mail.example.com.',
      'mail.example.com.',
      'already.example.',
      'already.example.',
    ])
  })
})
