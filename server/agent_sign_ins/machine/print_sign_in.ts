/** An agent runs this when it needs its sign-in. The machine code answers, and waits for the home. */
import '../../core/take_settings.ts';
import { connect } from 'node:net';
import { text } from 'node:stream/consumers';

const [socket, backend_key] = process.argv.slice(2);
try {
  const connection = connect(socket!);
  connection.write(`${backend_key}\n`);
  const { secret } = JSON.parse(await text(connection)) as { secret: string | null };
  if (secret === null) throw new Error('Sign in again at the home of Regular Staff.');
  process.stdout.write(secret);
} catch (error) {
  // The message of a JSON error can hold a part of the answer.
  const known = error instanceof Error && !(error instanceof SyntaxError);
  console.error(known ? error.message : 'Regular Staff on this machine did not answer.');
  process.exitCode = 1;
}
