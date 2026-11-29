import { Router, type Request, type Response } from 'express';
import { all, get, run, scalar, tx } from '../db/index.ts';
import { audit, can, flash, NotFoundError, requirePerm } from '../lib/auth.ts';
import { sendCsv } from '../lib/csv.ts';
import { eur, fmtDateTime, moneyInput, num, today } from '../lib/format.ts';
import { html } from '../lib/html.ts';
import { Form, qs } from '../lib/validate.ts';
import { appPage } from '../views/layout.ts';
import { badge, btn, card, csrf, empty, field, input, moneyInputField, pageHeader, postBtn, stat, textarea } from '../views/ui.ts';

const r = Router();

interface Item { id: number; name: string; sku: string | null; location: string | null; quantity: number; alert_threshold: number; unit_value_cents: number; note: string | null }

r.get('/', requirePerm('members:read'), async (req, res) => {
  const q = qs(req.query.q);
  const items = await all<Item>("SELECT * FROM stock_items WHERE (? = '' OR name ILIKE ? OR sku ILIKE ? OR location ILIKE ?) ORDER BY name", q, `%${q}%`, `%${q}%`, `%${q}%`);
  const value = await scalar('SELECT COALESCE(SUM(quantity * unit_value_cents),0) FROM stock_items');
  const low = items.filter((i) => i.alert_threshold > 0 && i.quantity <= i.alert_threshold).length;
  res.send(appPage(req, res, 'Inventaire', html`
    ${pageHeader('Inventaire', { subtitle: 'Matériel, marchandises et fournitures de l’association, avec mouvements de stock.',
      actions: html`${btn('Export CSV', '/inventaire/export.csv', { icon: 'download', tone: 'ghost' })}${can(req.user, 'stock:write') ? btn('Nouvel article', '/inventaire/nouveau', { icon: 'plus', tone: 'primary' }) : ''}` })}
    <div class="stats">${stat('Articles', num(items.length))}${stat('Valeur du stock', eur(value))}${stat('Sous le seuil d’alerte', num(low), { tone: low ? 'amber' : undefined })}</div>
    <form class="filters" method="get"><input type="search" name="q" value="${q}" placeholder="Rechercher un article, une référence, un emplacement…" maxlength="100"><button class="btn btn-secondary">Rechercher</button></form>
    ${card('', items.length ? html`<table class="table table-hover"><thead><tr><th>Article</th><th>Réf.</th><th>Emplacement</th><th class="right">Quantité</th><th class="right">Valeur</th></tr></thead><tbody>
      ${items.map((i) => html`<tr data-href="/inventaire/${i.id}"><td><a href="/inventaire/${i.id}">${i.name}</a></td><td class="muted">${i.sku ?? '—'}</td><td>${i.location ?? '—'}</td>
        <td class="right">${i.alert_threshold > 0 && i.quantity <= i.alert_threshold ? badge(num(i.quantity), 'amber') : num(i.quantity)}</td><td class="right">${eur(i.quantity * i.unit_value_cents)}</td></tr>`)}
    </tbody></table>` : empty('Inventaire vide', 'Ajoutez votre matériel (tables, sono, t-shirts, boissons…).'), { flush: true })}`));
});

r.get('/export.csv', requirePerm('members:read'), async (req, res) => {
  const items = await all<Item>('SELECT * FROM stock_items ORDER BY name');
  sendCsv(res, `inventaire-${today()}.csv`, ['Article', 'Référence', 'Emplacement', 'Quantité', 'Seuil', 'Valeur unitaire', 'Valeur totale'],
    items.map((i) => [i.name, i.sku, i.location, i.quantity, i.alert_threshold, (i.unit_value_cents / 100).toFixed(2).replace('.', ','), ((i.quantity * i.unit_value_cents) / 100).toFixed(2).replace('.', ',')]));
});

function itemForm(req: Request, res: Response, i: Partial<Item>, errors: Record<string, string> = {}): string {
  return appPage(req, res, 'Article', html`
    ${pageHeader(i.id ? `Modifier : ${i.name}` : 'Nouvel article', { crumbs: [['Inventaire', '/inventaire']] })}
    <form method="post" class="card card-body stack">${csrf(req)}
      <div class="grid-3">${field('Nom', input('name', i.name, { required: true, maxlength: 120 }), { required: true, error: errors.name })}
        ${field('Référence', input('sku', i.sku, { maxlength: 40 }), { error: errors.sku })}${field('Emplacement', input('location', i.location, { maxlength: 80 }))}</div>
      <div class="grid-3">${!i.id ? field('Quantité initiale', input('quantity', i.quantity ?? 0, { type: 'number', min: 0 }), { error: errors.quantity }) : ''}
        ${field("Seuil d'alerte", input('alert_threshold', i.alert_threshold ?? 0, { type: 'number', min: 0 }))}
        ${field('Valeur unitaire', moneyInputField('unit_value', moneyInput(i.unit_value_cents ?? 0)))}</div>
      ${field('Note', textarea('note', i.note, 2, 500))}
      <div class="form-actions"><button class="btn btn-primary" type="submit">Enregistrer</button><a class="btn btn-ghost" href="/inventaire">Annuler</a></div>
    </form>`);
}

function parseItem(f: Form) {
  return {
    name: f.text('name', { required: true, max: 120 }),
    sku: f.text('sku', { max: 40 }),
    location: f.text('location', { max: 80 }),
    quantity: f.int('quantity', { min: 0, max: 10_000_000 }) ?? 0,
    alert_threshold: f.int('alert_threshold', { min: 0, max: 10_000_000 }) ?? 0,
    unit_value_cents: f.money('unit_value') ?? 0,
    note: f.text('note', { max: 500 }),
  };
}

r.get('/nouveau', requirePerm('stock:write'), async (req, res) => void res.send(await itemForm(req, res, {})));
r.post('/nouveau', requirePerm('stock:write'), async (req, res) => {
  const f = new Form(req.body);
  const i = parseItem(f);
  if (i.sku && await get('SELECT 1 FROM stock_items WHERE sku = ?', i.sku)) f.error('sku', 'Référence déjà utilisée.');
  if (!f.ok) return void res.status(400).send(await itemForm(req, res, i as Partial<Item>, f.errors));
  const id = await tx(async () => {
    const iid = (await run('INSERT INTO stock_items (name, sku, location, quantity, alert_threshold, unit_value_cents, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
      i.name, i.sku, i.location, i.quantity, i.alert_threshold, i.unit_value_cents, i.note)).id;
    if (i.quantity) await run("INSERT INTO stock_moves (item_id, qty, reason, user_id) VALUES (?, ?, 'Stock initial', ?)", iid, i.quantity, req.user!.id);
    return iid;
  });
  await audit(req, 'stock.item_created', 'stock_item', id);
  flash(res, 'success', 'Article créé.');
  res.redirect(`/inventaire/${id}`);
});

const loadItem = async (req: Request): Promise<Item> => {
  const i = await get<Item>('SELECT * FROM stock_items WHERE id = ?', Number(req.params.id));
  if (!i) throw new NotFoundError('Article');
  return i;
};

r.get('/:id', requirePerm('members:read'), async (req, res) => {
  const i = await loadItem(req);
  const moves = await all<{ qty: number; reason: string; created_at: string; user: string | null }>(
    'SELECT m.qty, m.reason, m.created_at, u.name AS user FROM stock_moves m LEFT JOIN users u ON u.id = m.user_id WHERE m.item_id = ? ORDER BY m.id DESC LIMIT 100', i.id);
  const w = can(req.user, 'stock:write');
  res.send(appPage(req, res, i.name, html`
    ${pageHeader(i.name, { crumbs: [['Inventaire', '/inventaire']], subtitle: `${i.sku ?? 'sans référence'} · ${i.location ?? 'emplacement non précisé'}`,
      actions: w ? html`${btn('Modifier', `/inventaire/${i.id}/modifier`, { icon: 'edit' })}${postBtn(req, `/inventaire/${i.id}/supprimer`, '', { tone: 'ghost', icon: 'trash', confirm: 'Supprimer cet article et son historique ?' })}` : '' })}
    <div class="stats">${stat('En stock', num(i.quantity), { tone: i.alert_threshold && i.quantity <= i.alert_threshold ? 'amber' : undefined, hint: i.alert_threshold ? `seuil : ${i.alert_threshold}` : undefined })}${stat('Valeur', eur(i.quantity * i.unit_value_cents))}</div>
    <div class="grid-2-1">
      ${card('Mouvements', moves.length ? html`<table class="table"><tbody>${moves.map((m) => html`<tr><td class="nowrap muted">${fmtDateTime(m.created_at)}</td><td>${m.reason}</td><td class="muted">${m.user ?? ''}</td><td class="right ${m.qty < 0 ? 'neg' : 'pos'}">${m.qty > 0 ? '+' : ''}${m.qty}</td></tr>`)}</tbody></table>` : empty('Aucun mouvement', ''), { flush: true })}
      ${w ? card('Mouvement de stock', html`<form method="post" action="/inventaire/${i.id}/mouvement" class="stack">${csrf(req)}
        ${field('Quantité (+ entrée, − sortie)', input('qty', '', { type: 'number', required: true }))}
        ${field('Motif', input('reason', '', { required: true, maxlength: 150, placeholder: 'Achat, vente buvette, prêt, casse…' }))}
        <button class="btn btn-primary" type="submit">Enregistrer</button></form>`) : ''}
    </div>`));
});

r.get('/:id/modifier', requirePerm('stock:write'), async (req, res) => void res.send(await itemForm(req, res, await loadItem(req))));
r.post('/:id/modifier', requirePerm('stock:write'), async (req, res) => {
  const it = await loadItem(req);
  const f = new Form(req.body);
  const i = parseItem(f);
  if (i.sku && await get('SELECT 1 FROM stock_items WHERE sku = ? AND id <> ?', i.sku, it.id)) f.error('sku', 'Référence déjà utilisée.');
  if (!f.ok) return void res.status(400).send(await itemForm(req, res, { ...i, id: it.id } as Partial<Item>, f.errors));
  await run('UPDATE stock_items SET name = ?, sku = ?, location = ?, alert_threshold = ?, unit_value_cents = ?, note = ? WHERE id = ?', i.name, i.sku, i.location, i.alert_threshold, i.unit_value_cents, i.note, it.id);
  await audit(req, 'stock.item_updated', 'stock_item', it.id);
  flash(res, 'success', 'Article mis à jour.');
  res.redirect(`/inventaire/${it.id}`);
});

r.post('/:id/mouvement', requirePerm('stock:write'), async (req, res) => {
  const i = await loadItem(req);
  const f = new Form(req.body);
  const qty = f.int('qty', { required: true, min: -10_000_000, max: 10_000_000 });
  const reason = f.text('reason', { required: true, max: 150 });
  if (!f.ok || !qty) {
    flash(res, 'error', 'Quantité et motif requis.');
    return void res.redirect(`/inventaire/${i.id}`);
  }
  if (i.quantity + qty < 0) {
    flash(res, 'error', `Stock insuffisant (${i.quantity} disponible).`);
    return void res.redirect(`/inventaire/${i.id}`);
  }
  await tx(async () => {
    await run('INSERT INTO stock_moves (item_id, qty, reason, user_id) VALUES (?, ?, ?, ?)', i.id, qty, reason, req.user!.id);
    await run('UPDATE stock_items SET quantity = quantity + ? WHERE id = ?', qty, i.id);
  });
  await audit(req, 'stock.move', 'stock_item', i.id, { qty, reason });
  flash(res, 'success', 'Mouvement enregistré.');
  res.redirect(`/inventaire/${i.id}`);
});

r.post('/:id/supprimer', requirePerm('stock:write'), async (req, res) => {
  const i = await loadItem(req);
  await run('DELETE FROM stock_items WHERE id = ?', i.id);
  await audit(req, 'stock.item_deleted', 'stock_item', i.id, { name: i.name });
  flash(res, 'success', 'Article supprimé.');
  res.redirect('/inventaire');
});

export default r;
