function digits(value, max = 64) {
  return String(value || '').replace(/\D/g, '').slice(0, max);
}

function nullable(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

function validEmail(value) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim());
}

function validPhone(value, countryCode = '+55') {
  const number = digits(value, 24);
  if (!number) return true;
  return countryCode === '+55' ? number.length === 11 : number.length >= 6 && number.length <= 15;
}

function medicalAttachmentSignatureMatches(buffer, mime) {
  if (!buffer || buffer.length < 4) return false;
  if (mime === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/webp') return buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function safeUploadLocation(value) {
  const clean = nullable(value);
  if (!clean) return null;
  if (!clean.startsWith('/uploads/') || clean.includes('..')) return null;
  return clean;
}

module.exports = { digits, nullable, validEmail, validPhone, medicalAttachmentSignatureMatches, safeUploadLocation };
