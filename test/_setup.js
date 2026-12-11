import path from 'node:path'

import { callHook, makeConnection, makePlugin } from '@haraka/test-fixtures'
import * as tlds from '@haraka/tld'

// @haraka/tld loads its public suffix list asynchronously; without this
// get_organizational_domain() returns null and rdns_match/valid_hostname
// checks misfire.
export async function setup(opts = {}) {
  await tlds.ready

  const plugin = makePlugin('helo.checks', { register: false })
  plugin.config.root_path = path.resolve('test', 'config')
  plugin.register()

  const connection = makeConnection({ ip: opts.ip ?? '208.75.199.19' })

  return { plugin, connection }
}

// Run every method registered on hookName ('helo' or 'ehlo') in order,
// stopping early on the first DENY*/OK code. Returns the final {rc, msg}.
export async function runHookChain(plugin, hookName, connection, helo) {
  const denySet = new Set([DENY, DENYSOFT, DENYDISCONNECT, DENYSOFTDISCONNECT, OK])
  // Haraka records the greeting before it runs the hooks
  connection.hello.verb = hookName.toUpperCase()
  connection.hello.host = helo
  let last = { rc: undefined, msg: undefined }
  for (const method of plugin.hooks[hookName] ?? []) {
    last = await callHook(plugin, method, connection, helo)
    if (denySet.has(last.rc)) break
  }
  return last
}
