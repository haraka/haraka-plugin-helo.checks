import * as helo from 'haraka-plugin-helo.checks'

const ips: Promise<string[]> = helo.get_a_records('mail.example.com')
const skip: boolean = helo.should_skip({}, 'dynamic')

const hooks: Array<(...args: any[]) => unknown> = [
  helo.register,
  helo.load_re_file,
  helo.load_helo_checks_ini,
  helo.init,
  helo.host_mismatch,
  helo.valid_hostname,
  helo.match_re,
  helo.rdns_match,
  helo.bare_ip,
  helo.dynamic,
  helo.big_company,
  helo.literal_mismatch,
  helo.forward_dns,
  helo.proto_mismatch,
  helo.proto_mismatch_smtp,
  helo.proto_mismatch_esmtp,
  helo.emit_log,
]

// @ts-expect-error proto must be smtp or esmtp
helo.proto_mismatch(() => {}, {}, 'mail.example.com', 'lmtp')

// @ts-expect-error get_a_records needs a host
helo.get_a_records()

export { hooks, ips, skip }
