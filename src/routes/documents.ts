import { Router, type Request } from 'express';
import multer from 'multer';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { all, get, run } from '../db/index.ts';
import { audit, can, csrfAfterUpload, flash, ForbiddenError, NotFoundError, type Perm } from '../lib/auth.ts';
import { fmtDateTime } from '../lib/format.ts';
import { html, type SafeHtml } from '../lib/html.ts';
import { card, csrf, icon, postBtn } from '../views/ui.ts';

const r = Router();

type Entity = 'member' | 'event' | 'expense' | 'invoice' | 'donation';
const SECTIONS: Record<string, { entity: Entity; read: Perm; write: Perm; table: string }> = {
  adherents: { entity: 'member', read: 'members:read', write: 'members:write', table: 'members' },
  evenements: { entity: 'event', read: 'members:read', write: 'events:write', table: 'events' },
  depenses: { entity: 'expense', read: 'finance:read', write: 'finance:write', table: 'expenses' },
  factures: { entity: 'invoice', read: 'finance:read', write: 'finance:write', table: 'invoices' },
  dons: { entity: 'donation', read: 'finance:read', write: 'finance:write', table: 'donations' },
};
const ENTITY_SECTION = Object.fromEntries(Object.entries(SECTIONS).map(([k, v]) => [v.entity, k])) as Record<Entity, string>;

/** Types autorisés : extension + type MIME servi + signature (« magic bytes ») quand elle existe. */
const ALLOWED: Record<string, { mime: string; magic?: number[] }> = {
  pdf: { mime: 'application/pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  png: { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  jpg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  jpeg: { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
  webp: { mime: 'image/webp', magic: [0x52, 0x49, 0x46, 0x46] },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: [0x50, 0x4b, 0x03, 0x04] },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: [0x50, 0x4b, 0x03, 0x04] },
  odt: { mime: 'application/vnd.oasis.opendocument.text', magic: [0x50, 0x4b, 0x03, 0x04] },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', magic: [0x50, 0x4b, 0x03, 0x04] },
  txt: { mime: 'text/plain' },
  csv: { mime: 'text/csv' },
};

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1, fields: 5 } });

const fmtSize = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} Mo` : `${Math.ceil(n / 1024)} Ko`);

export function documentsCard(req: Request, entity: Entity, entityId: number, action: string): SafeHtml {
  const section = SECTIONS[ENTITY_SECTION[entity]];
  const docs = all<{ id: number; original_name: string; size: number; created_at: string }>(
    'SELECT id, original_name, size, created_at FROM documents WHERE entity = ? AND entity_id = ? ORDER BY id DESC', entity, entityId);
  const canWrite = can(req.user, section.write);
  return card('Documents', html`
    ${docs.length ? html`<ul class="list compact">${docs.map((d) => html`<li class="doc-row">
      <a href="/documents/${d.id}">${icon('file')}<span>${d.original_name}</span></a>
      <span class="muted small">${fmtSize(d.size)} · ${fmtDateTime(d.created_at)}</span>
      ${canWrite ? postBtn(req, `/documents/${d.id}/supprimer`, '', { tone: 'ghost', icon: 'trash', confirm: 'Supprimer ce document ?' }) : ''}
    </li>`)}</ul>` : html`<p class="muted">Aucun document.</p>`}
    ${canWrite ? html`<form method="post" action="${action}" enctype="multipart/form-data" class="upload-form">${csrf(req)}
      <input type="file" name="file" required accept=".${Object.keys(ALLOWED).join(',.')}">
      <button class="btn btn-secondary btn-sm" type="submit">${icon('upload')}Ajouter</button>
    </form><p class="muted small">PDF, images, Office/LibreOffice, 10 Mo max. Les fichiers sont stockés hors du dossier web.</p>` : ''}
  `);
}

const sectionOf = (name: unknown) => (typeof name === 'string' && Object.hasOwn(SECTIONS, name) ? SECTIONS[name] : undefined);

r.post('/:section/:id/documents', (req, res, next) => {
  const sec = sectionOf(req.params.section);
  if (!sec) return next();
  if (!can(req.user, sec.write)) return next(new ForbiddenError());
  next();
}, upload.single('file'), csrfAfterUpload, (req, res) => {
  const sec = sectionOf(req.params.section)!;
  const id = Number(req.params.id);
  const back = `/${String(req.params.section)}/${id}`;
  if (!Number.isInteger(id) || !get(`SELECT 1 FROM ${sec.table} WHERE id = ?`, id)) throw new NotFoundError();
  const file = req.file;
  if (!file) {
    flash(res, 'error', 'Aucun fichier reçu.');
    return void res.redirect(back);
  }
  const ext = path.extname(file.originalname).slice(1).toLowerCase();
  const rule = ALLOWED[ext];
  const magicOk = rule && (!rule.magic || rule.magic.every((b, i) => file.buffer[i] === b));
  if (!rule || !magicOk) {
    flash(res, 'error', 'Type de fichier non autorisé ou contenu ne correspondant pas à l’extension.');
    return void res.redirect(back);
  }
  const stored = randomUUID();
  writeFileSync(path.join(config.documentsDir, stored), file.buffer, { mode: 0o600 });
  const name = file.originalname.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 150) || `document.${ext}`;
  const docId = run(
    'INSERT INTO documents (entity, entity_id, original_name, stored_name, mime, size, sha256, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    sec.entity, id, name, stored, rule.mime, file.size, createHash('sha256').update(file.buffer).digest('hex'), req.user!.id,
  ).id;
  audit(req, 'document.uploaded', sec.entity, id, { document: docId, name });
  flash(res, 'success', 'Document ajouté.');
  res.redirect(back);
});

function loadDoc(req: Request, write = false) {
  const d = get<{ id: number; entity: Entity; entity_id: number; original_name: string; stored_name: string; mime: string }>('SELECT * FROM documents WHERE id = ?', Number(req.params.id));
  if (!d) throw new NotFoundError('Document');
  const sec = SECTIONS[ENTITY_SECTION[d.entity]];
  if (!sec || !can(req.user, write ? sec.write : sec.read)) throw new ForbiddenError();
  return { d, section: ENTITY_SECTION[d.entity] };
}

r.get('/documents/:id', (req, res) => {
  const { d } = loadDoc(req);
  const file = path.join(config.documentsDir, d.stored_name);
  if (!/^[0-9a-f-]{36}$/.test(d.stored_name) || !existsSync(file)) throw new NotFoundError('Fichier');
  audit(req, 'document.downloaded', d.entity, d.entity_id, { document: d.id });
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.original_name)}`);
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  createReadStream(file).pipe(res);
});

r.post('/documents/:id/supprimer', (req, res) => {
  const { d, section } = loadDoc(req, true);
  run('DELETE FROM documents WHERE id = ?', d.id);
  try {
    unlinkSync(path.join(config.documentsDir, d.stored_name));
  } catch {
    /* déjà absent */
  }
  audit(req, 'document.deleted', d.entity, d.entity_id, { name: d.original_name });
  flash(res, 'success', 'Document supprimé.');
  res.redirect(`/${section}/${d.entity_id}`);
});

export default r;
