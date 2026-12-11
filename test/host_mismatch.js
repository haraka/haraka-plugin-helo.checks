import { beforeEach, describe, it } from 'node:test'

import { callHook, assertCont, assertDeny, assertResult } from '@haraka/test-fixtures'

import { setup } from './_setup.js'

describe('host_mismatch', () => {
  let plugin, connection

  beforeEach(async () => {
    ;({ plugin, connection } = await setup())
    plugin.cfg.check.host_mismatch = true
  })

  it('skips when no previous helo recorded (1st)', async () => {
    const r = await callHook(plugin, 'host_mismatch', connection, 'a.example.com')
    assertCont(r)
    assertResult(connection, plugin, 'skip', 'host_mismatch(1st)')
  })

  it('passes when current helo matches previous', async () => {
    await callHook(plugin, 'init', connection, 'a.example.com')
    const r = await callHook(plugin, 'host_mismatch', connection, 'a.example.com')
    assertCont(r)
    assertResult(connection, plugin, 'pass', 'host_mismatch')
  })

  it('passes when helo differs only in case', async () => {
    await callHook(plugin, 'init', connection, 'Mail.Example.com')
    plugin.cfg.reject.host_mismatch = true
    const r = await callHook(plugin, 'host_mismatch', connection, 'mail.example.com')
    assertCont(r)
    assertResult(connection, plugin, 'pass', 'host_mismatch')
  })

  it('fails (no reject) when helo differs', async () => {
    await callHook(plugin, 'init', connection, 'helo.example.com')
    plugin.cfg.reject.host_mismatch = false
    const r = await callHook(plugin, 'host_mismatch', connection, 'anything')
    assertCont(r)
    assertResult(connection, plugin, 'fail')
  })

  it('DENYs when helo differs and reject=true', async () => {
    await callHook(plugin, 'init', connection, 'helo.example.com')
    plugin.cfg.reject.host_mismatch = true
    const r = await callHook(plugin, 'host_mismatch', connection, 'anything')
    assertDeny(r, /helo.example.com.*anything/i, DENY)
  })
})
