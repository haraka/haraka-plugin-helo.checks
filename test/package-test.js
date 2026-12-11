import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'

const require = createRequire(import.meta.url)

describe('package entry', () => {
  it('import() exposes the plugin', async () => {
    const plugin = await import('haraka-plugin-helo.checks')
    assert.equal(typeof plugin.register, 'function')
    assert.equal(typeof plugin.get_a_records, 'function')
  })

  it('require() returns the same module, as plugin loaders do', async () => {
    const plugin = require('haraka-plugin-helo.checks')
    const esm = await import('haraka-plugin-helo.checks')
    assert.equal(plugin.get_a_records, esm.get_a_records)
  })

  it('rejects deep imports', async () => {
    await assert.rejects(import('haraka-plugin-helo.checks/config/helo.checks.ini'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  })
})
