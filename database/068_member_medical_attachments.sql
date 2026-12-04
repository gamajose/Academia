-- 068_member_medical_attachments.sql
-- Pendencias medicas, atestado medico e anexo documental no cadastro de alunos

ALTER TABLE members
  ADD COLUMN IF NOT EXISTS has_medical_pendency boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS has_medical_certificate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS medical_certificate_url text,
  ADD COLUMN IF NOT EXISTS medical_certificate_name text,
  ADD COLUMN IF NOT EXISTS medical_certificate_mime text,
  ADD COLUMN IF NOT EXISTS medical_certificate_issued_at date,
  ADD COLUMN IF NOT EXISTS medical_certificate_expires_at date,
  ADD COLUMN IF NOT EXISTS medical_certificate_doctor text,
  ADD COLUMN IF NOT EXISTS medical_certificate_notes text;
