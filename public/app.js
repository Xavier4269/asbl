// Socius — améliorations progressives (l'application fonctionne aussi sans JavaScript).
(function () {
  'use strict';

  // Confirmation avant les actions sensibles
  document.addEventListener('submit', function (e) {
    var form = e.target;
    var msg = form.getAttribute('data-confirm') || (e.submitter && e.submitter.getAttribute('data-confirm'));
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target : null;
    if (!t) return;

    // Lignes de tableau cliquables
    var row = t.closest('tr[data-href]');
    if (row && !t.closest('a, button, input, select, form, summary, details')) {
      window.location.href = row.getAttribute('data-href');
      return;
    }
    // Fermer un message
    var dismiss = t.closest('[data-dismiss]');
    if (dismiss) { dismiss.parentElement.remove(); return; }
    // Copier dans le presse-papiers
    var copy = t.closest('[data-copy]');
    if (copy && navigator.clipboard) {
      navigator.clipboard.writeText(copy.getAttribute('data-copy')).then(function () {
        copy.classList.add('copied');
        copy.setAttribute('title', 'Copié !');
      });
      return;
    }
    if (t.closest('[data-print]')) { window.print(); return; }
    if (t.closest('[data-back]')) { if (history.length > 1) history.back(); else window.close(); return; }
    if (t.closest('[data-toggle-sidebar]')) { document.getElementById('sidebar').classList.toggle('open'); return; }

    // Montants suggérés (page de don)
    var pick = t.closest('.pick[data-amount]');
    if (pick) {
      var input = document.getElementById('f-amount');
      if (input) { input.value = pick.getAttribute('data-amount') + ',00'; input.focus(); }
      document.querySelectorAll('.pick').forEach(function (p) { p.classList.toggle('active', p === pick); });
      return;
    }
    // Lignes de facture
    if (t.closest('[data-add-line]')) {
      var body = document.querySelector('[data-lines] tbody');
      var tpl = body.querySelector('tr');
      var clone = tpl.cloneNode(true);
      clone.querySelectorAll('input').forEach(function (i) { i.value = i.name === 'line_qty' ? '1' : ''; });
      body.appendChild(clone);
      clone.querySelector('input').focus();
      return;
    }
    var rm = t.closest('[data-remove-line]');
    if (rm) {
      var tbody = rm.closest('tbody');
      if (tbody.rows.length > 1) rm.closest('tr').remove();
    }
  });

  // Filtres qui se soumettent automatiquement
  document.addEventListener('change', function (e) {
    if (e.target.matches('[data-autosubmit]')) e.target.form && e.target.form.submit();
    if (e.target.name === 'nature') toggleNature();
  });

  // Champs « personne morale » affichés seulement si utile
  function toggleNature() {
    var sel = document.getElementById('f-nature');
    if (!sel) return;
    document.querySelectorAll('[data-nature=morale]').forEach(function (el) {
      el.classList.toggle('is-hidden', sel.value !== 'morale');
    });
  }
  toggleNature();

  // Fermer les menus déroulants en cliquant ailleurs
  document.addEventListener('click', function (e) {
    document.querySelectorAll('details.menu[open]').forEach(function (d) {
      if (!d.contains(e.target)) d.removeAttribute('open');
    });
  });

  // Connexion unique depuis le portail : /sso#access_token=…
  var sso = document.querySelector('form[data-sso]');
  if (sso) {
    var m = /(?:^#|&)access_token=([\w.-]+)/.exec(window.location.hash);
    history.replaceState(null, '', window.location.pathname); // le jeton disparaît de l'adresse et de l'historique
    if (m) {
      sso.querySelector('[name=access_token]').value = m[1];
      sso.submit();
    } else {
      sso.insertAdjacentHTML('beforeend', '<div class="flash flash-error"><span>Lien de connexion incomplet. Rouvrez l’application depuis le portail.</span></div>');
    }
  }
})();
