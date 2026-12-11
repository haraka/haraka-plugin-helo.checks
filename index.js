import dns from 'node:dns'
import net from 'node:net'

import DSN from '@haraka/dsn'
import * as net_utils from '@haraka/net-utils'
import * as tlds from '@haraka/tld'
import * as utils from '@haraka/utils'

const helo_not_ascii = () =>
  DSN.create(
    501,
    'HELO/EHLO argument invalid - HELO hostname contains non-ASCII characters (RFC 5321 2.3.5), closing connection',
    5,
    4,
  )

const checks = [
  'match_re', // List of regexps
  'bare_ip', // HELO is bare IP (vs required Address Literal)
  'dynamic', // HELO hostname looks dynamic (dsl|dialup|etc...)
  'big_company', // Well known HELOs that must match rdns
  'valid_hostname', // HELO hostname is a legal DNS name
  'rdns_match', // HELO hostname matches rDNS
  'forward_dns', // HELO hostname resolves to the connecting IP
  'host_mismatch', // hostname differs between invocations
  // literal_mismatch is always registered
]

// these compare a greeting with an earlier one, so they must run on every greeting
const cross_greeting_checks = ['host_mismatch', 'proto_mismatch']

const canonical_ip = (ip) =>
  net.isIPv6(ip) ? new net.SocketAddress({ address: ip, family: 'ipv6' }).address : ip

export function register() {
  this.load_helo_checks_ini()

  if (this.cfg.check.proto_mismatch) {
    // NOTE: these *must* run before init
    this.register_hook('helo', 'proto_mismatch_smtp')
    this.register_hook('ehlo', 'proto_mismatch_esmtp')
  }

  // Always run init
  this.register_hook('helo', 'init')
  this.register_hook('ehlo', 'init')

  for (const c of checks) {
    if (!this.cfg.check[c]) continue // disabled in config
    this.register_hook('helo', c)
    this.register_hook('ehlo', c)
  }

  // IP literal that doesn't match remote IP
  this.register_hook('helo', 'literal_mismatch')
  this.register_hook('ehlo', 'literal_mismatch')

  // Always emit a log entry
  this.register_hook('helo', 'emit_log')
  this.register_hook('ehlo', 'emit_log')
}

export function load_re_file() {
  const regex_list = utils.valid_regexes(
    this.config.get('helo.checks.regexps', 'list', () => {
      this.load_re_file()
    }),
  )
  // pre-compile the regexes
  this.cfg.list_re = new RegExp(`^(${regex_list.join('|')})$`, 'i')
}

export function load_helo_checks_ini() {
  const booleans = [
    '+skip.private_ip',
    '+skip.relaying',

    '-reject.literal_mismatch',
    '+check.proto_mismatch',
    '-reject.proto_mismatch',
  ]

  for (const c of checks) {
    booleans.push(`+check.${c}`)
    booleans.push(`-reject.${c}`)
  }

  this.cfg = this.config.get('helo.checks.ini', { booleans }, () => {
    this.load_helo_checks_ini()
  })

  const chk = this.cfg.check
  chk.literal_mismatch = chk.literal_mismatch ?? 2

  this.cfg.skip.tlds = (this.cfg.skip.tlds ?? []).map((tld) => tld.toLowerCase())

  // backwards compatible with old config file
  if (this.cfg.check_no_dot !== undefined) chk.valid_hostname = !!this.cfg.check_no_dot
  if (this.cfg.check_dynamic !== undefined) chk.dynamic = !!this.cfg.check_dynamic
  if (this.cfg.check_raw_ip !== undefined) chk.bare_ip = !!this.cfg.check_raw_ip

  if (chk.mismatch !== undefined && chk.host_mismatch === undefined) {
    this.logerror('deprecated setting mismatch renamed to host_mismatch')
    chk.host_mismatch = chk.mismatch
  }
  if (this.cfg.reject.mismatch !== undefined && this.cfg.reject.mismatch) {
    this.logerror('deprecated setting mismatch renamed to host_mismatch')
    this.cfg.reject.host_mismatch = this.cfg.reject.mismatch
  }

  if (this.cfg.check.match_re) this.load_re_file()
}

export function init(next, connection, helo) {
  // Preserve the FIRST helo so host_mismatch can compare later
  const cur = connection.results.get('helo.checks')
  if (!cur || cur.helo_host === undefined) {
    connection.results.add(this, { helo_host: helo })
  }

  next()
}

/**
 * @param {any} connection
 * @param {string} test_name
 * @returns {boolean} true when the check should not run
 */
export function should_skip(connection, test_name) {
  if (
    !cross_greeting_checks.includes(test_name) &&
    connection.results.get('helo.checks')?._cleared
  ) {
    this.logdebug(connection, `SKIPPING: ${test_name}`)
    return true
  }

  if (this.cfg.skip.relaying && connection.relaying) {
    connection.results.add(this, { skip: `${test_name}(relay)` })
    return true
  }

  if (this.cfg.skip.private_ip && connection.remote.is_private) {
    connection.results.add(this, { skip: `${test_name}(private)` })
    return true
  }

  return false
}

export function host_mismatch(next, connection, helo) {
  if (this.should_skip(connection, 'host_mismatch')) return next()

  const prev_helo = connection.results.get('helo.checks')?.helo_host
  if (!prev_helo) {
    connection.results.add(this, { skip: 'host_mismatch(1st)' })
    return next()
  }

  if (prev_helo.toLowerCase() === helo.toLowerCase()) {
    connection.results.add(this, { pass: 'host_mismatch' })
    return next()
  }

  const msg = `host_mismatch(${prev_helo} / ${helo})`
  connection.results.add(this, { fail: msg })
  if (!this.cfg.reject.host_mismatch) return next()

  next(DENY, `HELO host ${msg}`)
}

export function valid_hostname(next, connection, helo) {
  if (this.should_skip(connection, 'valid_hostname')) return next()

  if (!helo) {
    connection.results.add(this, { fail: 'valid_hostname(empty)' })
    if (this.cfg.reject.valid_hostname) {
      return next(DENY, 'HELO host name invalid')
    }
    return next()
  }

  if (net_utils.is_ip_literal(helo)) {
    connection.results.add(this, { skip: 'valid_hostname(literal)' })
    return next()
  }

  let failed = false

  if (!/\./.test(helo)) {
    connection.results.add(this, { fail: 'valid_hostname(no_dot)' })
    if (this.cfg.reject.valid_hostname) {
      return next(DENY, 'HELO host must be a FQDN or address literal (RFC 5321 2.3.5)')
    }
    failed = true
  }

  // RFC 5321 2.3.5: the entire HELO hostname must be ASCII.
  if (!/^[\x20-\x7E]+$/.test(helo)) {
    connection.results.add(this, { fail: 'valid_hostname(not_ascii)' })
    if (this.cfg.reject.valid_hostname) {
      return next(DENY, helo_not_ascii())
    }
    failed = true
  }

  // this will fail if TLD is invalid or hostname is a public suffix
  if (!tlds.get_organizational_domain(helo)) {
    const tld = helo.split(/\./).reverse()[0].toLowerCase()
    if (this.cfg.skip.tlds.includes(tld) || this.cfg.skip.tlds.includes(`.${tld}`)) {
      if (!failed) connection.results.add(this, { skip: `valid_hostname(${tld})` })
      return next()
    }
    connection.results.add(this, { fail: 'valid_hostname' })
    if (this.cfg.reject.valid_hostname) {
      return next(DENY, 'HELO host name invalid')
    }
    failed = true
  }

  if (!failed) connection.results.add(this, { pass: 'valid_hostname' })

  next()
}

export function match_re(next, connection, helo) {
  if (this.should_skip(connection, 'match_re')) return next()

  if (this.cfg.list_re?.test(helo)) {
    connection.results.add(this, { fail: 'match_re' })
    if (this.cfg.reject.match_re) {
      return next(DENY, 'That HELO not allowed here')
    }
    return next()
  }
  connection.results.add(this, { pass: 'match_re' })
  next()
}

export function rdns_match(next, connection, helo) {
  if (this.should_skip(connection, 'rdns_match')) return next()

  if (!helo) {
    connection.results.add(this, { fail: 'rdns_match(empty)' })
    return next()
  }

  if (net_utils.is_ip_literal(helo)) {
    connection.results.add(this, { fail: 'rdns_match(literal)' })
    return next()
  }

  const r_host = connection.remote.host
  if (r_host && helo === r_host) {
    connection.results.add(this, { pass: 'rdns_match' })
    return next()
  }

  const rdns_od = tlds.get_organizational_domain(r_host)
  const helo_od = tlds.get_organizational_domain(helo)
  if (rdns_od && helo_od && rdns_od === helo_od) {
    connection.results.add(this, { pass: 'rdns_match(org_dom)' })
    return next()
  }

  connection.results.add(this, { fail: 'rdns_match' })
  if (this.cfg.reject.rdns_match) {
    return next(DENY, 'HELO host does not match rDNS')
  }
  next()
}

export function bare_ip(next, connection, helo) {
  if (this.should_skip(connection, 'bare_ip')) return next()

  // RFC 2821, 4.1.1.1  Address literals must be in brackets
  // RAW IPs must be formatted: "[1.2.3.4]" not "1.2.3.4" in HELO
  if (net_utils.get_ipany_re('^(?:IPv6:)?', '$', '').test(helo)) {
    connection.results.add(this, { fail: 'bare_ip(invalid literal)' })
    if (this.cfg.reject.bare_ip) {
      return next(DENY, 'Invalid address format in HELO')
    }
    return next()
  }

  connection.results.add(this, { pass: 'bare_ip' })
  next()
}

export function dynamic(next, connection, helo) {
  if (this.should_skip(connection, 'dynamic')) return next()

  // Skip if no dots or an IP literal or address
  if (!/\./.test(helo)) {
    connection.results.add(this, { skip: 'dynamic(no dots)' })
    return next()
  }

  if (net_utils.get_ipany_re('^\\[?(?:IPv6:)?', '\\]?$', '').test(helo)) {
    connection.results.add(this, { skip: 'dynamic(literal)' })
    return next()
  }

  if (net_utils.is_ip_in_str(connection.remote.ip, helo)) {
    connection.results.add(this, { fail: 'dynamic' })
    if (this.cfg.reject.dynamic) {
      return next(DENY, 'HELO is dynamic')
    }
    return next()
  }

  connection.results.add(this, { pass: 'dynamic' })
  next()
}

export function big_company(next, connection, helo) {
  if (this.should_skip(connection, 'big_company')) return next()

  if (net_utils.is_ip_literal(helo)) {
    connection.results.add(this, { skip: 'big_co(literal)' })
    return next()
  }

  if (!this.cfg.bigco) {
    connection.results.add(this, { err: 'big_co(config missing)' })
    return next()
  }

  const domain = helo.toLowerCase().replace(/\.$/, '')
  if (!this.cfg.bigco[domain]) {
    connection.results.add(this, { pass: 'big_co(not)' })
    return next()
  }

  const rdns = connection.remote.host
  if (!rdns || rdns === 'Unknown' || rdns === 'DNSERROR') {
    connection.results.add(this, { fail: 'big_co(rDNS)' })
    if (this.cfg.reject.big_company) {
      return next(DENY, 'Big company w/o rDNS? Unlikely.')
    }
    return next()
  }

  const allowed_rdns = this.cfg.bigco[domain].split(/,/)
  for (const allow of allowed_rdns) {
    const re = new RegExp(`(?:^|\\.)${allow.replaceAll('.', '\\.')}$`, 'i')
    if (re.test(rdns)) {
      connection.results.add(this, { pass: 'big_co' })
      return next()
    }
  }

  connection.results.add(this, { fail: 'big_co' })
  if (this.cfg.reject.big_company) {
    return next(DENY, 'You are not who you say you are')
  }
  next()
}

export function literal_mismatch(next, connection, helo) {
  if (this.should_skip(connection, 'literal_mismatch')) return next()

  const literal = net_utils.get_ipany_re('^\\[(?:IPv6:)?', '\\]$', '').exec(helo)
  if (!literal) {
    connection.results.add(this, { pass: 'literal_mismatch' })
    return next()
  }

  const lmm_mode = parseInt(this.cfg.check.literal_mismatch, 10)
  const helo_ip = literal[1]
  if (lmm_mode > 2 && net_utils.is_private_ip(helo_ip)) {
    connection.results.add(this, { pass: 'literal_mismatch(private)' })
    return next()
  }

  if (lmm_mode > 1 && net.isIPv4(helo_ip) && net.isIPv4(connection.remote.ip)) {
    if (net_utils.same_ipv4_network(connection.remote.ip, [helo_ip])) {
      connection.results.add(this, { pass: 'literal_mismatch' })
      return next()
    }

    connection.results.add(this, { fail: 'literal_mismatch' })
    if (this.cfg.reject.literal_mismatch === true) {
      return next(DENY, 'HELO IP literal not in the same /24 as your IP address')
    }
    return next()
  }

  if (canonical_ip(helo_ip) === canonical_ip(connection.remote.ip)) {
    connection.results.add(this, { pass: 'literal_mismatch' })
    return next()
  }

  connection.results.add(this, { fail: 'literal_mismatch' })
  if (this.cfg.reject.literal_mismatch === true) {
    return next(DENY, 'HELO IP literal does not match your IP address')
  }
  next()
}

export async function forward_dns(next, connection, helo) {
  if (this.should_skip(connection, 'forward_dns')) return next()
  if (!this.cfg.check.valid_hostname) {
    connection.results.add(this, {
      err: 'forward_dns(valid_hostname disabled)',
    })
    return next()
  }

  if (net_utils.is_ip_literal(helo)) {
    connection.results.add(this, { skip: 'forward_dns(literal)' })
    return next()
  }

  if (!connection.results.has('helo.checks', 'pass', /^valid_hostname/)) {
    connection.results.add(this, { fail: 'forward_dns(invalid_hostname)' })
    if (this.cfg.reject.forward_dns) {
      return next(DENY, 'Invalid HELO host cannot achieve forward DNS match')
    }
    return next()
  }

  let ips
  try {
    ips = await this.get_a_records(helo)
  } catch (err) {
    // get_a_records tolerates "no such host" codes by returning []; only a
    // fatal lookup error (e.g. timeout) reaches here, with its code intact
    connection.results.add(this, { fail: `forward_dns(${err.code})` })
    if (err.code === dns.TIMEOUT && this.cfg.reject.forward_dns) {
      return next(DENYSOFT, 'DNS timeout resolving your HELO hostname')
    }
    connection.results.add(this, {
      err: `forward_dns(${err.message})`,
      emit_log_level: 'warn',
    })
    return next()
  }

  if (!ips || ips?.length === 0) {
    connection.results.add(this, { fail: 'forward_dns(no ips)' })
    return next()
  }

  connection.results.add(this, { ips })
  if (ips.includes(connection.remote.ip)) {
    connection.results.add(this, { pass: 'forward_dns' })
    return next()
  }

  // some valid hosts (facebook.com, hotmail.com) use a generic HELO
  // hostname that resolves but doesn't contain the IP that is
  // connecting. If their rDNS passed, and their HELO hostname is in
  // the same domain, consider it close enough.
  if (connection.results.has('helo.checks', 'pass', /^rdns_match/)) {
    const helo_od = tlds.get_organizational_domain(helo)
    const rdns_od = tlds.get_organizational_domain(connection.remote.host)
    if (helo_od && helo_od === rdns_od) {
      connection.results.add(this, { pass: 'forward_dns(domain)' })
      return next()
    }
    connection.results.add(this, { msg: `od miss: ${helo_od}, ${rdns_od}` })
  }

  connection.results.add(this, { fail: 'forward_dns(no IP match)' })
  if (this.cfg.reject.forward_dns) {
    return next(DENY, 'HELO host has no forward DNS match')
  }
  next()
}

/**
 * @param {Function} next
 * @param {any} connection
 * @param {string} helo
 * @param {'smtp' | 'esmtp'} proto the protocol of the greeting being checked
 */
export function proto_mismatch(next, connection, helo, proto) {
  if (this.should_skip(connection, 'proto_mismatch')) return next()

  if (!connection.results.get('helo.checks')?._cleared) return next()

  if (
    (connection.esmtp && proto === 'smtp') ||
    (!connection.esmtp && proto === 'esmtp')
  ) {
    connection.results.add(this, { fail: `proto_mismatch(${proto})` })
    if (this.cfg.reject.proto_mismatch) {
      return next(DENY, `${proto === 'smtp' ? 'HELO' : 'EHLO'} protocol mismatch`)
    }
  }

  next()
}

export function proto_mismatch_smtp(next, connection, helo) {
  this.proto_mismatch(next, connection, helo, 'smtp')
}

export function proto_mismatch_esmtp(next, connection, helo) {
  this.proto_mismatch(next, connection, helo, 'esmtp')
}

export function emit_log(next, connection) {
  // Spits out an INFO log entry. Default looks like this:
  // [helo.checks] helo_host: [182.212.17.35], fail:big_co(rDNS) rdns_match(literal), pass:valid_hostname, match_re, bare_ip, literal_mismatch, mismatch, skip:dynamic(literal), valid_hostname(literal)
  //
  // Although sometimes useful, that's a bit verbose. I find that I'm rarely
  // interested in the passes, the helo_host is already logged elsewhere,
  // and so I set this in config/results.ini:
  //
  // [helo.checks]
  // order=fail,pass,msg,err,skip
  // hide=helo_host,multi,pass
  //
  // Thus set, my log entries look like this:
  //
  // [UUID] [helo.checks] fail:rdns_match
  // [UUID] [helo.checks]
  // [UUID] [helo.checks] fail:dynamic
  connection.loginfo(this, connection.results.collate(this))
  // registered last, so reaching it means no check rejected this greeting
  connection.results.add(this, { _cleared: true })
  next()
}

/**
 * The IPv4 and IPv6 addresses of host. Lookups that find no such host yield [].
 * @param {string} host
 * @returns {Promise<string[]>}
 * @throws {NodeJS.ErrnoException} a fatal lookup error, when no address was found
 */
export async function get_a_records(host) {
  if (!/\./.test(host)) {
    // a single label is not a host name
    const e = new Error('invalid hostname')
    e.code = dns.NOTFOUND
    throw e
  }

  // fully qualify, to ignore any search options in /etc/resolv.conf
  if (!/\.$/.test(host)) host = `${host}.`

  const { addrs, errors } = await net_utils.getHostIPs(host)
  const ips = [...new Set(addrs)]

  // "no such host" codes just mean no forward DNS; surface a fatal lookup
  // error (e.g. timeout) only when we found no addresses at all
  const tolerated = [dns.NODATA, dns.NOTFOUND, dns.SERVFAIL]
  const fatal = errors.find((e) => !tolerated.includes(e.code))
  if (!ips.length && fatal) throw fatal

  return ips
}
