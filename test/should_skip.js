import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import { assertResult, callHook, assertCont } from '@haraka/test-fixtures'

import { setup } from './_setup.js'

describe('should_skip', () => {
  let plugin, connection

  beforeEach(async () => {
    ;({ plugin, connection } = await setup())
  })

  it('returns true (and short-circuits) when relaying and skip.relaying=true', () => {
    plugin.cfg.skip.relaying = true
    connection.relaying = true
    assert.equal(plugin.should_skip(connection, 'bare_ip'), true)
    assertResult(connection, plugin, 'skip', 'bare_ip(relay)')
  })

  it('returns true when remote is private and skip.private_ip=true', () => {
    plugin.cfg.skip.private_ip = true
    connection.remote.is_private = true
    assert.equal(plugin.should_skip(connection, 'bare_ip'), true)
    assertResult(connection, plugin, 'skip', 'bare_ip(private)')
  })

  it('returns false until a greeting has cleared the checks', () => {
    assert.equal(plugin.should_skip(connection, 'bare_ip'), false)
    assert.equal(plugin.should_skip(connection, 'bare_ip'), false)
  })

  it('returns true once a greeting has cleared the checks', async () => {
    await callHook(plugin, 'emit_log', connection, 'a.example.com')
    assert.equal(plugin.should_skip(connection, 'bare_ip'), true)
  })

  for (const check of ['host_mismatch', 'proto_mismatch']) {
    it(`returns false for ${check} after a greeting cleared the checks`, async () => {
      await callHook(plugin, 'emit_log', connection, 'a.example.com')
      assert.equal(plugin.should_skip(connection, check), false)
    })
  }

  it('integration: bare_ip skips when relaying', async () => {
    plugin.cfg.check.bare_ip = true
    plugin.cfg.skip.relaying = true
    connection.relaying = true
    const r = await callHook(plugin, 'bare_ip', connection, '192.0.2.1')
    assertCont(r)
    assertResult(connection, plugin, 'skip', 'bare_ip(relay)')
  })
})
