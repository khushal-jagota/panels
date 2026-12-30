import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { WAIT_MS, api, decide, expect, openPage, proposeAsWorker, test, withDatabase } from './support/fixtures.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('the approval note sends a picked picture and a pasted file back with Send it back', async ({ railServer, newContext }) => {
  const server = railServer;
  const project = await api.post(server, '/api/projects', { name: 'Approval attachments' });
  const ticket = await api.post(server, '/api/tickets', {
    title: 'Send back with a screenshot',
    worker_type: 'coding',
    brief: 'Agreed brief.',
    project_id: project.id,
    manager: { kind: 'chief', id: 'chief' },
  });
  const ticketId = String(ticket.id);
  await decide(server, ticketId, `approve-brief-${ticketId}`, {
    decision: 'approve', field: 'brief',
    next_ceiling: 'needs_what_changes',
    next_holder: { kind: 'owner', id: 'owner' },
  });
  await proposeAsWorker(server, ticketId, 'A proposal that needs a screenshot to explain the change.');

  const page = await openPage(await newContext(), server, `#/workspace/${ticketId}`, '[data-approval-block]');
  page.setDefaultTimeout(WAIT_MS);
  await page.setViewportSize({ width: 1200, height: 900 });
  const card = page.locator('[data-approval-block]');
  await card.locator('[data-revision-note]').fill('The header is wrong, see the screenshot.');
  const imageTransfer = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().includes('/attachment-uploads/') && response.url().endsWith('/bytes'));
  await card.locator('input[type=file]').setInputFiles({ name: 'header.png', mimeType: 'image/png', buffer: PNG });
  const imageUpload = await imageTransfer;
  expect(imageUpload.ok(), await imageUpload.text()).toBe(true);
  const imageStatus = await imageUpload.json();
  expect(imageStatus.state).toBe('ready');
  expect(imageStatus.media_type).toBe('image/png');
  await expect(card.locator('[data-chat-image-preview], .chat-att.img')).toHaveCount(1);
  const fileTransfer = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().includes('/attachment-uploads/') && response.url().endsWith('/bytes'));
  await card.locator('[data-revision-note]').evaluate((field) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['# Notes\n'], 'notes.md', { type: 'text/markdown' }));
    field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  const fileUpload = await fileTransfer;
  expect(fileUpload.ok(), await fileUpload.text()).toBe(true);
  const fileStatus = await fileUpload.json();
  expect(fileStatus.state).toBe('ready');
  await expect(card.locator('.chat-att.file')).toContainText('notes.md');

  const evidence = process.env.REGULAR_STAFF_TICKET_EVIDENCE_DIR;
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await card.screenshot({ path: join(evidence, 'approval-note-with-attachments.png') });
  }
  const sent = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes(`/api/tickets/${ticketId}/decision-operations/`),
  );
  await card.locator('[data-send-back]').click();
  const response = await sent;
  const { receipt } = await response.json();
  expect(receipt.outcome).toBe('applied');
  const attachments = response.request().postDataJSON().attachments;
  expect(attachments).toEqual([
    { piece: 'attachment_upload', upload_id: imageStatus.upload_id, width: 1, height: 1 },
    { piece: 'attachment_upload', upload_id: fileStatus.upload_id },
  ]);

  const saved = withDatabase(server, (db) =>
    db.read((tx) =>
      tx.get<{ command_json: string }>('SELECT command_json FROM api_operations WHERE operation_id=?', [
        receipt.operation_id,
      ]),
    ),
  );
  expect(JSON.parse(saved!.command_json).attachments).toEqual(attachments);
  for (const [status, bytes] of [[imageStatus, PNG], [fileStatus, Buffer.from('# Notes\n')]] as const) {
    const pinned = await api.get(server, `/api/conversation/attachment-uploads/${status.upload_id}`);
    expect(pinned.state).toBe('admitted');
    expect(readFileSync(join(dirname(server.dbPath), 'files', 'video-uploads', status.upload_id))).toEqual(bytes);
  }
  await expect(card.locator('.chat-att')).toHaveCount(0);
});
