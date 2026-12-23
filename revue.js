// Revue hebdomadaire (GET /api/revue et /api/goals). Transverse : aucune requête ne porte le contexte.
(function () {
    'use strict';

    const { dateTW, span } = window.ObjectifCard;
    const $ = (id) => document.getElementById(id);
    const A_TRIER_MAX = 20;

    let etat = null;
    let enCours = false;
    let erreurDeChargement = false;

    function message(texte, erreur = false) {
        erreurDeChargement = false;
        const montrer = (el, t) => { el.textContent = t; el.hidden = !t; };
        if (!texte || erreur) montrer($('revue-erreur'), texte);
        if (!texte || !erreur) montrer($('revue-message'), texte);
    }

    function carte(tache) { return window.taskCardManager.createTaskCard(tache, 'full'); }

    // Titre « … (N) », phrase si la liste est vide, un <li> par élément affiché.
    function remplir(id, titre, elements, li, max = Infinity) {
        $(id + '-titre').textContent = `${titre} (${elements.length})`;
        $(id + '-vide').hidden = elements.length > 0;
        const liste = $(id);
        liste.textContent = '';
        elements.slice(0, max).forEach(e => liste.appendChild(li(e)));
    }

    function ligneFaite(t) {
        const li = document.createElement('li');
        const fin = dateTW(t.end);
        li.append(
            span('revue-date', fin ? fin.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) : ''),
            span('revue-description', t.description || ''));
        return li;
    }

    function ligneCarte(t) {
        const li = document.createElement('li');
        li.appendChild(carte(t));
        return li;
    }

    function blocage() {
        if (!etat.revues.length) return 'Aucune revue à clore';
        const compte = (n, suite) => `${n} ${n > 1 ? 'tâches' : 'tâche'} ${suite}`;
        const restes = [];
        if (etat.en_retard.length) restes.push(compte(etat.en_retard.length, 'en retard'));
        if (etat.a_trier.length) restes.push(compte(etat.a_trier.length, 'à trier'));
        return restes.length ? 'Il reste ' + restes.join(' et ') : '';
    }

    function majPied() {
        $('revue-clore').disabled = enCours || !etat || !etat.peut_clore;
        const b = $('revue-blocage');
        b.textContent = etat ? blocage() : '';
        b.hidden = !b.textContent;
        $('revue-programmer').hidden = !etat || etat.programmee !== false;
    }

    async function lire(url) {
        const r = await fetch(url);
        const d = await r.json().catch(() => null);
        if (!r.ok || !d) throw new Error((d && d.detail) || `Erreur ${r.status}`);
        return d;
    }

    async function chargerRevue() {
        try {
            const d = await lire('/api/revue');
            await window.taskCardManager.templatesReady;
            etat = d;
            remplir('revue-faites', 'Fait cette semaine', d.faites, ligneFaite);
            remplir('revue-en-retard', 'En retard', d.en_retard, ligneCarte);
            remplir('revue-a-trier', 'À trier', d.a_trier, ligneCarte, A_TRIER_MAX);
            remplir('revue-semaine', 'Semaine à venir', d.semaine, ligneCarte);
            const autres = d.a_trier.length - A_TRIER_MAX;
            const suite = $('revue-a-trier-suite');
            suite.textContent = autres > 0 ? `et ${autres} autres` : '';
            suite.hidden = autres <= 0;
        } catch (e) {
            etat = null;
            throw e;
        } finally {
            majPied();
        }
    }

    async function chargerObjectifs() {
        const d = await lire('/api/goals');
        await window.taskCardManager.templatesReady;
        remplir('revue-objectifs', 'Objectifs', d.goals || [], g => window.ObjectifCard.creer(g, carte));
    }

    async function charger() {
        const echecs = (await Promise.allSettled([chargerRevue(), chargerObjectifs()]))
            .filter(r => r.status === 'rejected').map(r => r.reason.message);
        if (echecs.length) {
            message(echecs.join(' ; '), true);
            erreurDeChargement = true;
        } else if (erreurDeChargement) {
            message('');
        }
    }

    // POST puis relecture ; le message est posé après, pour qu'elle ne l'efface pas.
    async function agir(url, succes) {
        if (enCours) return;
        enCours = true;
        $('revue-programmer').disabled = true;
        majPied();
        message('');
        let texte = succes, refus = false;
        try {
            const r = await fetch(url, { method: 'POST' });
            if (!r.ok) {
                const d = await r.json().catch(() => null);
                texte = (d && d.detail) || `Erreur ${r.status}`;
                refus = true;
            }
        } catch (e) {
            texte = 'Erreur réseau';
            refus = true;
        }
        await charger();
        message(texte, refus);
        enCours = false;
        $('revue-programmer').disabled = false;
        majPied();
    }

    $('revue-clore').addEventListener('click', () => agir('/api/revue/clore', 'Revue faite.'));
    $('revue-programmer').addEventListener('click',
        () => agir('/api/revue/programmer', 'Revue programmée chaque lundi.'));
    document.addEventListener('tw-task-added', () => charger());
    // Émis par la barre après une synchro. Les filtres projet/tags (clientOnly) ne concernent pas la revue.
    document.addEventListener('tw-filter-change', (e) => { if (!e.detail || !e.detail.clientOnly) charger(); });

    window.ObjectifCard.monterCartes({ modalId: 'revue-task-editor', message, recharger: charger });
    charger();
})();
