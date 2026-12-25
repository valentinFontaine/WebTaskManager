// Page Objectifs : liste, création et modification. API : /api/goals.
(function () {
    'use strict';

    const NATURES = { deliverable: 'Livrable', frequency: 'Fréquence', time: 'Temps' };
    const JOURS = [['mon', 'Lundi'], ['tue', 'Mardi'], ['wed', 'Mercredi'], ['thu', 'Jeudi'],
                   ['fri', 'Vendredi'], ['sat', 'Samedi'], ['sun', 'Dimanche']];

    const $ = (id) => document.getElementById(id);
    let uuidEdite = null;

    function pad(n, l = 2) { return String(n).padStart(l, '0'); }

    // Saisie « 02/04/2027 » (jj/mm/aaaa) -> Date a minuit local ; null si illisible ou
    // impossible (31/02). Un input type=date suivrait la langue du navigateur (mm/jj).
    function lireDate(texte) {
        const r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((texte || '').trim());
        if (!r) return null;
        const [j, m, a] = [+r[1], +r[2], +r[3]];
        const d = new Date(a, m - 1, j, 0, 0, 0);
        if (d.getFullYear() !== a || d.getMonth() !== m - 1 || d.getDate() !== j) return null;
        return d;
    }

    function texteDate(d) {
        return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${pad(d.getFullYear(), 4)}`;
    }

    // « 02/04/2027 » -> minuit local -> « 20270401T220000Z » (UTC) ; vide -> null.
    // finDeJournee : 23:59:59 local (« 20270402T215959Z »), pour que le jour de fin compte.
    function dateVersTw(valeur, finDeJournee = false) {
        const d = lireDate(valeur);
        if (!d) return null;
        if (finDeJournee) d.setHours(23, 59, 59);
        return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
               `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    }

    // « 20261231T230000Z » -> date locale « 01/01/2027 ».
    function twVersDate(tw) {
        const r = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(tw || '');
        if (!r) return '';
        const d = new Date(Date.UTC(+r[1], +r[2] - 1, +r[3], +r[4], +r[5], +r[6]));
        return texteDate(d);
    }

    function nombreOuNull(valeur) {
        if (valeur === '' || valeur == null) return null;
        const n = Number(valeur);
        return Number.isFinite(n) ? n : null;
    }

    function texte(el, t) { el.textContent = t; return el; }

    // ── Liste ────────────────────────────────────────────────────────────────
    function resume(g) {
        const bouts = [NATURES[g.nature] || g.nature];
        if (g.nature === 'time' && g.cible != null) bouts.push(`${g.cible / 60} h`);
        else if (g.cible != null) bouts.push(`cible ${g.cible}`);
        if (g.tolerance != null) bouts.push(`tolérance ${g.tolerance} %`);
        if (g.projet) bouts.push(g.projet);
        if ((g.tags || []).length) bouts.push(g.tags.map((t) => '+' + t).join(' '));
        const d = twVersDate(g.debut), f = twVersDate(g.fin);
        if (d || f) bouts.push(`${d} → ${f}`);
        return bouts.join(' · ');
    }

    function afficher(donnees) {
        const liste = $('objectifs-liste');
        liste.replaceChildren();
        for (const g of donnees.goals || []) {
            const li = document.createElement('li');
            li.dataset.uuid = g.uuid;
            const corps = document.createElement('div');
            corps.append(texte(document.createElement('strong'), g.phrase));
            corps.append(document.createElement('br'));
            const det = texte(document.createElement('span'), resume(g));
            det.className = 'objectif-detail';
            corps.append(det);
            const bouton = texte(document.createElement('button'), 'Modifier');
            bouton.type = 'button';
            bouton.className = 'objectif-modifier';
            bouton.addEventListener('click', () => ouvrirFormulaire(g));
            li.append(corps, bouton);
            liste.append(li);
        }
        const ill = $('objectifs-illisibles');
        ill.replaceChildren();
        for (const f of donnees.illisibles || []) {
            const li = document.createElement('li');
            li.textContent = `${f.phrase || f.uuid} — ${f.erreur}`;
            ill.append(li);
        }
        document.querySelector('.objectifs-titre-illisibles').hidden = !(donnees.illisibles || []).length;
    }

    async function charger() {
        try {
            const r = await fetch('/api/goals');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const donnees = await r.json();
            afficher(donnees);
            // Les mêmes objets pour la semaine type (semaine.js), sans seconde lecture.
            document.dispatchEvent(new CustomEvent('objectifs:charges', { detail: donnees.goals || [] }));
        } catch (e) {
            afficherErreurs(['Chargement des objectifs impossible : ' + e.message]);
            $('objectif-form').hidden = false;
        }
    }

    // ── Formulaire ───────────────────────────────────────────────────────────
    function afficherErreurs(liste) {
        const ul = $('objectif-erreurs');
        ul.replaceChildren();
        for (const e of liste) ul.append(texte(document.createElement('li'), e));
    }

    function majNature() {
        const nature = $('objectif-nature').value;
        const sansCible = nature === 'deliverable';
        $('objectif-cible-label').hidden = sansCible;
        $('objectif-tolerance-label').hidden = sansCible;
        $('objectif-cible-unite').textContent = nature === 'time' ? '(heures)' : '';
    }

    function ajouterCreneau(c) {
        const ligne = document.createElement('div');
        ligne.className = 'objectif-creneau';
        const sel = document.createElement('select');
        sel.className = 'creneau-jour';
        for (const [v, l] of JOURS) {
            const o = texte(document.createElement('option'), l);
            o.value = v;
            sel.append(o);
        }
        const debut = document.createElement('input');
        debut.type = 'time'; debut.className = 'creneau-debut';
        const fin = document.createElement('input');
        fin.type = 'time'; fin.className = 'creneau-fin';
        const retirer = texte(document.createElement('button'), 'Retirer');
        retirer.type = 'button'; retirer.className = 'creneau-retirer';
        retirer.addEventListener('click', () => ligne.remove());
        if (c) { sel.value = c.jour; debut.value = c.debut; fin.value = c.fin; }
        ligne.append(sel, debut, fin, retirer);
        $('objectif-creneaux').append(ligne);
    }

    function ouvrirFormulaire(g) {
        uuidEdite = g ? g.uuid : null;
        afficherErreurs([]);
        $('objectif-phrase').value = g ? g.phrase : '';
        $('objectif-nature').value = g ? g.nature : 'frequency';
        let cible = g && g.cible != null ? g.cible : '';
        if (g && g.nature === 'time' && g.cible != null) cible = g.cible / 60;
        $('objectif-cible').value = cible;
        $('objectif-tolerance').value = g && g.tolerance != null ? g.tolerance : '';
        $('objectif-debut').value = g ? twVersDate(g.debut) : '';
        $('objectif-fin').value = g ? twVersDate(g.fin) : '';
        $('objectif-projet').value = g && g.projet ? g.projet : '';
        $('objectif-tags').value = g ? (g.tags || []).join(' ') : '';
        $('objectif-creneaux').replaceChildren();
        if (g) for (const c of g.creneaux || []) ajouterCreneau(c);
        majNature();
        $('objectif-form').hidden = false;
        // La semaine type et la liste repoussent le formulaire sous l'écran.
        $('objectif-form').scrollIntoView({ block: 'nearest' });
    }

    function fermerFormulaire() {
        $('objectif-form').hidden = true;
        uuidEdite = null;
    }

    function lireFormulaire() {
        const nature = $('objectif-nature').value;
        let cible = null, tolerance = null;
        if (nature !== 'deliverable') {
            cible = nombreOuNull($('objectif-cible').value);
            if (cible != null && nature === 'time') cible = Math.round(cible * 60);
            tolerance = nombreOuNull($('objectif-tolerance').value);
        }
        const creneaux = [...document.querySelectorAll('#objectif-creneaux .objectif-creneau')]
            .map((l) => ({
                jour: l.querySelector('.creneau-jour').value,
                debut: l.querySelector('.creneau-debut').value,
                fin: l.querySelector('.creneau-fin').value,
            }));
        return {
            phrase: $('objectif-phrase').value,
            nature, cible, tolerance,
            debut: dateVersTw($('objectif-debut').value),
            fin: dateVersTw($('objectif-fin').value, true),
            projet: $('objectif-projet').value,
            creneaux,
            // Espaces ou virgules, `+` initial tolere : c'est ainsi qu'on ecrit un tag.
            tags: $('objectif-tags').value.split(/[\s,]+/).map((t) => t.replace(/^\+/, '')).filter(Boolean),
        };
    }

    async function enregistrer() {
        afficherErreurs([]);
        const illisibles = [['objectif-debut', 'Début'], ['objectif-fin', 'Fin']]
            .filter(([id]) => $(id).value.trim() && !lireDate($(id).value))
            .map(([, nom]) => `${nom} : date attendue au format jj/mm/aaaa.`);
        if (illisibles.length) { afficherErreurs(illisibles); return; }
        const url = uuidEdite ? `/api/goals/${encodeURIComponent(uuidEdite)}` : '/api/goals';
        try {
            const r = await fetch(url, {
                method: uuidEdite ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(lireFormulaire()),
            });
            let corps = null;
            try { corps = await r.json(); } catch { /* corps non JSON */ }
            if (!r.ok) {
                const d = corps && corps.detail;
                if (d && Array.isArray(d.erreurs)) afficherErreurs(d.erreurs);
                else if (typeof d === 'string') afficherErreurs([d]);
                else afficherErreurs([`Erreur du serveur (HTTP ${r.status}).`]);
                return;
            }
            fermerFormulaire();
            await charger();
        } catch (e) {
            afficherErreurs(['Enregistrement impossible : ' + e.message]);
        }
    }

    async function chargerProjets() {
        try {
            const r = await fetch('/api/projects');
            const d = await r.json();
            const noms = Array.isArray(d) ? d : (d.projects || []);
            const dl = $('objectif-projets');
            for (const n of noms) {
                const o = document.createElement('option');
                o.value = n;
                dl.append(o);
            }
        } catch { /* la saisie libre reste possible */ }
    }

    $('objectif-nouveau').addEventListener('click', () => ouvrirFormulaire(null));
    $('objectif-annuler').addEventListener('click', fermerFormulaire);
    $('objectif-enregistrer').addEventListener('click', enregistrer);
    $('objectif-nature').addEventListener('change', majNature);
    $('objectif-creneau-ajouter').addEventListener('click', () => ajouterCreneau(null));
    for (const bouton of document.querySelectorAll('.objectif-calendrier')) {
        const champ = $(bouton.dataset.cible);
        const natif = $(bouton.dataset.cible + '-calendrier');
        const recopier = () => {
            const r = /^(\d{4})-(\d{2})-(\d{2})$/.exec(natif.value);
            if (r) champ.value = `${r[3]}/${r[2]}/${r[1]}`;
        };
        natif.addEventListener('input', recopier);
        natif.addEventListener('change', recopier);
        bouton.addEventListener('click', () => {
            const d = lireDate(champ.value);
            natif.value = d ? `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '';
            try { natif.showPicker(); } catch { natif.focus(); }
        });
    }

    // Créneaux posés sur la grille pendant que le formulaire de l'objectif est ouvert.
    document.addEventListener('semaine:modifiee', (e) => {
        if ($('objectif-form').hidden || uuidEdite !== e.detail.uuid) return;
        $('objectif-creneaux').replaceChildren();
        for (const c of e.detail.creneaux) ajouterCreneau(c);
    });

    majNature();
    chargerProjets();
    charger();
}());
