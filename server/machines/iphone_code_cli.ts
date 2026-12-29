import { CLI_COMMAND } from '../cli/command_name.ts';
/** `panels iphone-code`: the code of the Add iPhone page as a picture, for a message. */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { encode } from 'uqr';
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { emit, send } from '../cli/http.ts';
import {
  IPHONE_CODE_BORDER,
  iphoneConnectLink,
  TAILSCALE_GUIDE,
} from '../shared/iphoneConnectLink.ts';

const MODULE_PIXELS = 12;
/** The white edge of the page: 8 of the 200 pixels that the code has there. */
const EDGE = 8 / 200;

export async function run_iphone_code(inv: Invocation): Promise<CommandResult> {
  const { home_address } = await send(inv, 'GET', '/api/machines/home-address');
  if (home_address === null)
    return emit(
      null,
      false,
      [
        'There is no code yet. This home has no Tailscale address, and an iPhone needs one to reach it.',
        '',
        'Tell the User:',
        '- In the Mac app, with this home on the same Mac: open Settings, then Add iPhone, and press Continue. Regular Staff sets up Tailscale and restarts once. Then the page shows the code.',
        `- On any other home: set up Tailscale Serve first. The guide is ${TAILSCALE_GUIDE}`,
      ].join('\n'),
    );
  const link = iphoneConnectLink(home_address);
  const temporary = inv.environment.TMPDIR?.trim() || tmpdir();
  const out = inv.values.out ? resolve(inv.values.out) : await mkdtemp(join(temporary, 'iphone-'));
  await mkdir(out, { recursive: true });
  const path = join(out, 'iphone-code.png');
  await writeFile(path, code_png(link));
  return emit(
    null,
    false,
    [
      `Picture: ${path}`,
      `Link: ${link}`,
      '',
      'Send both to the User in one message:',
      `${CLI_COMMAND} send-message --owner --file '${path}' <<'MESSAGE'`,
      'Open the Camera on your iPhone and point it at this code. If you do not have the app yet, the code takes you to it. Then scan the code once more in the app.',
      '',
      '![](iphone-code.png)',
      '',
      `If you read this on the iPhone, [open this link](${link}).`,
      'MESSAGE',
      '',
      'The code and the link hold the address of this home, and no password.',
    ].join('\n'),
  );
}

/** The code, black on white, as the Add iPhone page draws it. */
function code_png(link: string): Buffer {
  const { data, size } = encode(link, { border: IPHONE_CODE_BORDER });
  const edge = Math.round(size * MODULE_PIXELS * EDGE);
  const side = size * MODULE_PIXELS + 2 * edge;
  const module_at = (pixel: number) => Math.floor((pixel - edge) / MODULE_PIXELS);
  // Each row starts with its filter byte, which stays 0.
  const pixels = Buffer.alloc((side + 1) * side);
  for (let y = 0; y < side; y += 1)
    for (let x = 0; x < side; x += 1)
      if (!data[module_at(y)]?.[module_at(x)]) pixels[y * (side + 1) + 1 + x] = 255;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header[8] = 8; // Bits for each pixel, in gray.
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    png_chunk('IHDR', header),
    png_chunk('IDAT', deflateSync(pixels)),
    png_chunk('IEND', Buffer.alloc(0)),
  ]);
}

function png_chunk(type: string, body: Buffer): Buffer {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const chunk = Buffer.alloc(named.length + 8);
  chunk.writeUInt32BE(body.length, 0);
  named.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(named), named.length + 4);
  return chunk;
}
