import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validChatFileContent } from '../api/_lib/chatFileValidation.ts';

test('rejeita HTML disfarçado de PDF e imagem', () => {
  const fake = new TextEncoder().encode('<script>alert(1)</script>');
  assert.equal(validChatFileContent(fake, 'application/pdf'), false);
  assert.equal(validChatFileContent(fake, 'image/png'), false);
  assert.equal(validChatFileContent(fake, 'text/plain'), false);
});

test('reconhece cabeçalhos reais e rejeita arquivos binários como texto', () => {
  assert.equal(validChatFileContent(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]), 'application/pdf'), true);
  assert.equal(validChatFileContent(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), 'image/png'), true);
  assert.equal(validChatFileContent(Uint8Array.from([0xff, 0xfe, 0x00]), 'text/plain'), false);
});

test('não aceita ZIP genérico como documento Office', () => {
  const archive = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not-a-document.zip')]);
  assert.equal(validChatFileContent(archive, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), false);
});
