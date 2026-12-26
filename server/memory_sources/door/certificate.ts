import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

/** One value of ASN.1: its kind, its length and its content. */
function der(tag: number, ...content: readonly Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  // In as few bytes as possible. GBrain refuses more, and Node does not.
  const length = Buffer.from(
    body.length.toString(16).padStart(body.length < 256 ? 2 : 4, '0'),
    'hex',
  );
  return Buffer.concat([Buffer.from([tag, 0x80 + length.length]), length, body]);
}
const list = (...items: readonly Uint8Array[]) => der(0x30, ...items);
const words = (tag: number, text: string) => der(tag, Buffer.from(text, 'latin1'));
const kind = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const ECDSA_SHA256 = '2a8648ce3d040302';
const COMMON_NAME = '550403';
const HOST_NAMES = '551d11';

/**
 * A certificate for these hosts that only one GBrain process trusts. Node can make a key but no
 * certificate, and a home does not always have `openssl`.
 */
export function certificate_for(hosts: readonly string[]): { key: string; certificate: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm = list(kind(ECDSA_SHA256));
  const name = list(der(0x31, list(kind(COMMON_NAME), words(0x0c, 'Regular Staff memory'))));
  const day = (from_now: number) =>
    // Two digits for the year, as a certificate has them before 2050.
    words(
      0x17,
      new Date(Date.now() + from_now * 86_400_000).toISOString().replace(/^..|[-:T]|\.\d+/g, ''),
    );
  const facts = list(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1]), randomBytes(8)),
    algorithm,
    name,
    list(day(-1), day(3650)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      list(list(kind(HOST_NAMES), der(0x04, list(...hosts.map((host) => words(0x82, host)))))),
    ),
  );
  const signature = sign('sha256', facts, privateKey);
  const whole = list(facts, algorithm, der(0x03, Buffer.from([0]), signature));
  const lines = whole.toString('base64').replace(/.{64}/g, '$&\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    certificate: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  };
}
