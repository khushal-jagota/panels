import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const input = readFileSync(0);
try {
  const key = createPrivateKey({ key: Buffer.from(input.toString().trim(), 'base64'), format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error();
  process.stdout.write(sign(null, readFileSync(process.argv[2]), key));
} catch {
  console.error('Cannot sign the Linux update list.');
  process.exitCode = 1;
} finally {
  input.fill(0);
}
