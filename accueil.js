// Page d'accueil : une ligne par objectif (statut, avancement, prochaine tâche). API : GET /api/goals.
(function () {
    'use strict';

    const LIBELLES = {
        a_l_heure: "À l'heure", a_risque: 'À risque', en_retard: 'En retard',
        non_commence: 'Pas commencé', atteint: 'Atteint', non_atteint: 'Non atteint',
        non_calcule: 'Non calculé',
    };
    const SANS_ATTENDU = ['non_commence', 'atteint', 'non_atteint'];

    const $ = (id) => document.getElementById(id);

    // Nombre à la française, au plus une décimale, zéros inutiles retirés.
    function nombre(n) {
        return String(Math.round(n * 10) / 10).replace('.', ',');
    }

    function heures(minutes) { return nombre(minutes / 60) + ' h'; }

    function avancement(g) {
        const s = g.statut;
        if (!s || s.realise == null || s.cible == null) return '';
        let fmt;
        if (g.nature === 'frequency') fmt = nombre;
        else if (g.nature === 'time') fmt = heures;
        else return '';
        let t = `${fmt(s.realise)} / ${fmt(s.cible)}`;
        if (!SANS_ATTENDU.includes(s.statut) && s.attendu != null) t += ` (attendu ${fmt(s.attendu)})`;
        return t;
    }

    function span(classe, texte) {
        const el = document.createElement('span');
        el.className = classe;
        el.textContent = texte;
        return el;
    }

    function ligne(g) {
        const li = document.createElement('li');
        li.dataset.uuid = g.uuid;
        li.appendChild(span('objectif-phrase', g.phrase));
        li.appendChild(span('objectif-projet', g.projet || ''));

        const code = g.statut ? g.statut.statut : 'aucun';
        const st = span('objectif-statut', g.statut ? (LIBELLES[code] || code) : 'Fiche invalide');
        st.dataset.statut = code;
        li.appendChild(st);

        li.appendChild(span('objectif-avancement', avancement(g)));
        li.appendChild(span('objectif-prochaine', g.prochaine ? g.prochaine.description : 'Aucune tâche'));

        const n = g.statut ? g.statut.sans_duree : 0;
        if (n > 0) li.appendChild(span('objectif-sans-duree', `${n} ${n > 1 ? 'tâches' : 'tâche'} sans durée`));
        return li;
    }

    async function charger() {
        const erreur = $('accueil-erreur');
        try {
            const r = await fetch('/api/goals');
            if (!r.ok) {
                let detail = '';
                try { detail = (await r.json()).detail || ''; } catch { /* corps non JSON */ }
                throw new Error(`Erreur ${r.status}${detail ? ' : ' + detail : ''}`);
            }
            const d = await r.json();
            const goals = d.goals || [];
            const illisibles = d.illisibles || [];

            const liste = $('accueil-objectifs');
            liste.textContent = '';
            goals.forEach(g => liste.appendChild(ligne(g)));
            $('accueil-vide').hidden = goals.length > 0;

            const ul = $('accueil-illisibles');
            ul.textContent = '';
            illisibles.forEach(f => {
                const li = document.createElement('li');
                li.textContent = `${f.phrase || f.uuid} : ${f.erreur}`;
                ul.appendChild(li);
            });
            ul.hidden = illisibles.length === 0;
            $('accueil-illisibles-bloc').hidden = illisibles.length === 0;
            erreur.hidden = true;
        } catch (e) {
            erreur.textContent = e.message;
            erreur.hidden = false;
        }
    }

    charger();
})();
