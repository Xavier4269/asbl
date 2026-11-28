import { Router } from 'express';
import { all, scalar } from '../db/index.ts';
import { can, requirePerm } from '../lib/auth.ts';
import { eur, monthLabel, num, pct, today } from '../lib/format.ts';
import { html } from '../lib/html.ts';
import { appPage } from '../views/layout.ts';
import { barChart, card, donut, hbar, MEMBER_STATUS, pageHeader, stackedBars, stat } from '../views/ui.ts';

const r = Router();

r.get('/', requirePerm('members:read'), (req, res) => {
  const t = today();
  const year = Number(t.slice(0, 4));
  const showFinance = can(req.user, 'finance:read');

  const byStatus = all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM members WHERE anonymized_at IS NULL GROUP BY status");
  const byType = all<{ label: string; color: string; n: number }>("SELECT t.label, t.color, COUNT(m.id) AS n FROM member_types t LEFT JOIN members m ON m.type_id = t.id AND m.status = 'active' GROUP BY t.id ORDER BY n DESC");
  const byNature = all<{ nature: string; n: number }>("SELECT nature, COUNT(*) AS n FROM members WHERE status = 'active' GROUP BY nature");
  const byCity = all<{ city: string; n: number }>("SELECT COALESCE(NULLIF(TRIM(city),''), 'Non renseignée') AS city, COUNT(*) AS n FROM members WHERE status = 'active' GROUP BY LOWER(city) ORDER BY n DESC LIMIT 10");
  const ages = all<{ band: string; n: number }>(
    `SELECT CASE WHEN birth_date IS NULL THEN 'Inconnu'
        WHEN (julianday(?) - julianday(birth_date)) / 365.25 < 18 THEN '< 18 ans'
        WHEN (julianday(?) - julianday(birth_date)) / 365.25 < 30 THEN '18–29 ans'
        WHEN (julianday(?) - julianday(birth_date)) / 365.25 < 45 THEN '30–44 ans'
        WHEN (julianday(?) - julianday(birth_date)) / 365.25 < 60 THEN '45–59 ans'
        WHEN (julianday(?) - julianday(birth_date)) / 365.25 < 75 THEN '60–74 ans'
        ELSE '75 ans et +' END AS band, COUNT(*) AS n
     FROM members WHERE status = 'active' AND nature = 'physique' GROUP BY band`, t, t, t, t, t);
  const bandOrder = ['< 18 ans', '18–29 ans', '30–44 ans', '45–59 ans', '60–74 ans', '75 ans et +', 'Inconnu'];

  const months: string[] = [];
  for (let i = 23; i >= 0; i--) {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - i);
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  const joins = new Map(all<{ ym: string; n: number }>("SELECT substr(joined_at,1,7) AS ym, COUNT(*) AS n FROM members WHERE joined_at >= ? AND status <> 'draft' GROUP BY ym", `${months[0]}-01`).map((x) => [x.ym, x.n]));
  const leaves = new Map(all<{ ym: string; n: number }>('SELECT substr(resigned_at,1,7) AS ym, COUNT(*) AS n FROM members WHERE resigned_at >= ? GROUP BY ym', `${months[0]}-01`).map((x) => [x.ym, x.n]));

  // Taux de renouvellement : membres ayant cotisé l'an dernier et qui ont aussi cotisé cette année
  const lastYearPayers = scalar("SELECT COUNT(DISTINCT member_id) FROM subscriptions WHERE substr(date_start,1,4) = ?", String(year - 1));
  const renewed = scalar(
    "SELECT COUNT(DISTINCT member_id) FROM subscriptions WHERE substr(date_start,1,4) = ? AND member_id IN (SELECT member_id FROM subscriptions WHERE substr(date_start,1,4) = ?)",
    String(year), String(year - 1));
  const retention = lastYearPayers ? (renewed / lastYearPayers) * 100 : 0;

  const years = [year - 4, year - 3, year - 2, year - 1, year].map(String);
  const income = (cat: string) => {
    const m = new Map(all<{ y: string; total: number }>('SELECT substr(date,1,4) AS y, SUM(amount_cents) AS total FROM payments WHERE category = ? AND amount_cents > 0 GROUP BY y', cat).map((x) => [x.y, x.total]));
    return years.map((y) => m.get(y) ?? 0);
  };
  const avgSub = scalar("SELECT COALESCE(AVG(amount_cents),0) FROM subscriptions WHERE amount_cents > 0 AND substr(date_start,1,4) = ?", String(year));
  const attendance = all<{ title: string; seats: number }>(
    "SELECT e.title, COALESCE(SUM(r.seats),0) AS seats FROM events e LEFT JOIN event_registrations r ON r.event_id = e.id AND r.status <> 'cancelled' WHERE substr(e.starts_at,1,4) = ? GROUP BY e.id ORDER BY e.starts_at DESC LIMIT 8", String(year));

  res.send(appPage(req, res, 'Statistiques', html`
    ${pageHeader('Statistiques', { subtitle: 'Évolution et composition de la base de membres, finances et activités.' })}
    <div class="stats">
      ${stat('Membres actifs', num(byStatus.find((s) => s.status === 'active')?.n ?? 0))}
      ${stat(`Taux de renouvellement ${year}`, pct(retention), { hint: `${num(renewed)} / ${num(lastYearPayers)} cotisants ${year - 1}`, tone: retention >= 70 ? 'green' : retention >= 50 ? 'amber' : 'red' })}
      ${stat(`Adhésions ${year}`, num(months.filter((m) => m.startsWith(String(year))).reduce((s, m) => s + (joins.get(m) ?? 0), 0)))}
      ${showFinance ? stat(`Cotisation moyenne ${year}`, eur(Math.round(avgSub))) : ''}
    </div>
    ${card('Entrées et sorties de membres (24 mois)', stackedBars(months.map(monthLabel), [
      { name: 'Adhésions', color: '#10b981', values: months.map((m) => joins.get(m) ?? 0) },
      { name: 'Départs', color: '#ef4444', values: months.map((m) => leaves.get(m) ?? 0) },
    ]))}
    <div class="grid-3">
      ${card('Par statut', donut(byStatus.map((s) => ({ label: MEMBER_STATUS[s.status]?.[0] ?? s.status, value: s.n, color: { draft: '#f59e0b', active: '#10b981', resigned: '#94a3b8', excluded: '#ef4444' }[s.status] }))))}
      ${card('Par type (actifs)', donut(byType.map((t) => ({ label: t.label, value: t.n, color: t.color }))))}
      ${card('Personnes / organisations', donut(byNature.map((n) => ({ label: n.nature === 'morale' ? 'Personnes morales' : 'Personnes physiques', value: n.n }))))}
    </div>
    <div class="grid-2">
      ${card('Localités (top 10)', hbar(byCity.map((c) => ({ label: c.city, value: c.n }))))}
      ${card("Tranches d'âge", hbar(bandOrder.map((b) => ({ label: b, value: ages.find((a) => a.band === b)?.n ?? 0 }))))}
    </div>
    ${showFinance ? card('Recettes par année', stackedBars(years, [
      { name: 'Cotisations', color: '#4f46e5', values: income('subscription') },
      { name: 'Dons', color: '#ec4899', values: income('donation') },
      { name: 'Événements', color: '#0ea5e9', values: income('event') },
      { name: 'Factures', color: '#f59e0b', values: income('invoice') },
      { name: 'Autres', color: '#94a3b8', values: income('other') },
    ], { money: true })) : ''}
    ${attendance.length ? card(`Participation aux événements ${year}`, barChart(attendance.reverse().map((a) => ({ label: a.title.slice(0, 14), value: a.seats })), { color: '#0ea5e9' })) : ''}
  `));
});

export default r;
