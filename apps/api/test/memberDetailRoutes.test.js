const test = require('node:test');
const assert = require('node:assert/strict');

const { digits, validEmail, medicalAttachmentSignatureMatches, safeUploadLocation } = require('../lib/memberValidation');

test('digits mantém somente números e respeita o limite', () => {
  assert.equal(digits('166.233.555-55', 11), '16623355555');
  assert.equal(digits('(32) 9 9919-2233', 11), '32999192233');
});

test('validEmail aceita vazio e valida formato básico', () => {
  assert.equal(validEmail(''), true);
  assert.equal(validEmail('nome@email.com'), true);
  assert.equal(validEmail('nome-sem-arroba'), false);
});

test('medicalAttachmentSignatureMatches valida PDF e imagens permitidas', () => {
  assert.equal(medicalAttachmentSignatureMatches(Buffer.from('%PDF-1.7\n'), 'application/pdf'), true);
  assert.equal(medicalAttachmentSignatureMatches(Buffer.from('not-a-pdf'), 'application/pdf'), false);
  assert.equal(medicalAttachmentSignatureMatches(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'), true);
  assert.equal(medicalAttachmentSignatureMatches(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'), true);
});

test('safeUploadLocation aceita apenas caminhos relativos em /uploads/', () => {
  assert.equal(safeUploadLocation('/uploads/medical-123.pdf'), '/uploads/medical-123.pdf');
  assert.equal(safeUploadLocation('/uploads/../etc/passwd'), null);
  assert.equal(safeUploadLocation('https://evil.example/a.pdf'), null);
});
