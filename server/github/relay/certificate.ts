/**
 * The certificate that lets Git speak to the relay as `github.com`. Each machine makes its own at
 * each start. Its key stays in memory, and only the Git settings of agents trust it.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const LIFETIME_DAYS = 397;
const DAY = 86_400_000;

function der(tag: number, ...parts: Buffer[]): Buffer {
  const content = Buffer.concat(parts);
  const size = content.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}
const hex = (text: string): Buffer => Buffer.from(text, 'hex');
const sequence = (...parts: Buffer[]): Buffer => der(0x30, ...parts);
const identifier = (text: string): Buffer => der(0x06, hex(text));
const time = (at: number): Buffer =>
  der(
    0x17,
    Buffer.from(
      new Date(at)
        .toISOString()
        .replace(/[-:T]|\.\d+/g, '')
        .slice(2),
    ),
  );
const extension = (oid: string, value: Buffer, critical = false): Buffer =>
  sequence(identifier(oid), ...(critical ? [hex('0101ff')] : []), der(0x04, value));

const ECDSA_SHA256 = sequence(identifier('2a8648ce3d040302'));
const COMMON_NAME = '550403';

export function make_certificate(
  names: readonly string[],
  now = Date.now(),
): { key: string; certificate: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const public_der = publicKey.export({ type: 'spki', format: 'der' });
  const name = sequence(
    der(0x31, sequence(identifier(COMMON_NAME), der(0x0c, Buffer.from('Regular Staff relay')))),
  );
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const key_id = der(0x04, createHash('sha1').update(public_der).digest());
  const content = sequence(
    der(0xa0, hex('020102')),
    der(0x02, serial),
    ECDSA_SHA256,
    name,
    sequence(time(now - DAY), time(now + LIFETIME_DAYS * DAY)),
    name,
    public_der,
    der(
      0xa3,
      sequence(
        extension('551d13', sequence(hex('0101ff')), true),
        // Digital signature, and the signature under itself.
        extension('551d0f', hex('03020284'), true),
        extension('551d25', sequence(identifier('2b06010505070301'))),
        extension('551d0e', key_id),
        extension('551d11', sequence(...names.map((host) => der(0x82, Buffer.from(host))))),
      ),
    ),
  );
  const signature = sign('sha256', content, privateKey);
  const whole = sequence(content, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature));
  const lines = whole
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    certificate: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  };
}
