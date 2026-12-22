// Page d'accueil : bloc « Aujourd'hui » (GET /api/tasks) puis une ligne par objectif (GET /api/goals).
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

    // Prochaine tache : son nom ouvre la popup d'edition, la coche la termine.
    function suite(p) {
        const bloc = span('objectif-suite', '');
        if (!p) {
            bloc.appendChild(span('objectif-prochaine', 'Aucune tâche'));
            return bloc;
        }
        const nom = document.createElement('button');
        nom.type = 'button';
        nom.className = 'objectif-prochaine';
        nom.title = 'Modifier la tâche';
        nom.textContent = p.description;
        nom.addEventListener('click', () => ouvrirEdition(p.uuid));
        const coche = document.createElement('button');
        coche.type = 'button';
        coche.className = 'objectif-terminer';
        coche.title = 'Terminer la tâche';
        coche.setAttribute('aria-label', 'Terminer : ' + p.description);
        coche.textContent = '✔';
        coche.addEventListener('click', () => terminer(p));
        bloc.append(coche, nom);
        return bloc;
    }

    function message(texte, erreur = false) {
        const m = $('accueil-message');
        m.textContent = texte;
        m.classList.toggle('erreur', erreur);
        m.hidden = !texte;
    }

    let editeur = null;
    function initEditeur() {
        if (editeur || typeof TaskEditor === 'undefined') return;
        editeur = new TaskEditor({
            showAllFields: true,
            priorityFormat: 'letters',
            language: 'fr',
            modalId: 'accueil-task-editor',
            onSaveSuccess: () => { message(''); charger(); },
            onSaveError: (e) => message(e || "Erreur lors de l'enregistrement.", true),
            onCancel: () => {},
        });
    }

    // La tache complete vient de /api/tasks (la prochaine de /api/goals n'en porte
    // qu'un extrait), comme dans graphe.js.
    // createModal() charge son gabarit par fetch : showForTask() appele avant la fin
    // relance createModal et laisse deux popups (meme garde que nav.js).
    function editeurPret() {
        return new Promise((resolve) => {
            (function verifier() {
                if (editeur.modal && editeur.template) resolve();
                else setTimeout(verifier, 20);
            }());
        });
    }

    async function ouvrirEdition(uuid) {
        initEditeur();
        if (!editeur) return;
        message('');
        await editeurPret();
        try {
            const r = await fetch('/api/tasks');
            if (!r.ok) return message(`Récupération de la tâche impossible (${r.status}).`, true);
            const tache = ((await r.json()).tasks || []).find(t => t.uuid === uuid);
            if (!tache) return message("Tâche introuvable : impossible de l'éditer.", true);
            editeur.showForTask(tache);
        } catch (e) {
            message('Erreur réseau lors de la récupération de la tâche.', true);
        }
    }

    // Sans confirmation, comme les cartes et le graphe. Seul `success` fait foi.
    async function terminer(p) {
        try {
            const r = await fetch('/api/task/' + encodeURIComponent(p.uuid) + '/done', { method: 'POST' });
            const d = await r.json().catch(() => null);
            if (!r.ok || !d || !d.success) {
                const raison = (d && (d.detail || d.message)) || 'erreur ' + r.status + '.';
                return message('Clôture refusée : ' + raison, true);
            }
            await charger();
            message('Tâche terminée : ' + p.description);
        } catch (e) {
            message('Erreur réseau lors de la clôture.', true);
        }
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
        li.appendChild(suite(g.prochaine));

        const n = g.statut ? g.statut.sans_duree : 0;
        if (n > 0) li.appendChild(span('objectif-sans-duree', `${n} ${n > 1 ? 'tâches' : 'tâche'} sans durée`));
        return li;
    }

    // --- Bloc « Aujourd'hui » : tâches en attente filtrées dans le fuseau local ---
    function dureeMinutes(texte) {
        const t = (texte || '').trim().toLowerCase();
        if (!t) return 0;
        let m = t.match(/^p(?:(\d+)d)?(?:t(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?)?$/);
        if (m && t !== 'p') {
            return (+(m[1] || 0)) * 1440 + (+(m[2] || 0)) * 60 + (+(m[3] || 0)) + Math.round((+(m[4] || 0)) / 60);
        }
        m = t.match(/^(\d+(?:\.\d+)?)\s*(min|m|h|d)$/);
        if (m) return Math.round(+m[1] * { min: 1, m: 1, h: 60, d: 1440 }[m[2]]);
        m = t.match(/^(\d+)\s*h\s*\+?\s*(\d+)\s*(?:min|m)?$/);
        if (m) return +m[1] * 60 + +m[2];
        return null;
    }

    function formaterMinutes(min) {
        if (min < 60) return min + ' min';
        const h = Math.floor(min / 60), r = min % 60;
        return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
    }

    // 20261221T093000Z -> Date
    function dateTW(s) {
        const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s || '');
        return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
    }

    const deuxCh = (n) => String(n).padStart(2, '0');

    function ligneTache(t, glissee, debut, fin) {
        const li = document.createElement('li');
        li.dataset.uuid = t.uuid;
        const sch = dateTW(t.scheduled), due = dateTW(t.due);
        if (glissee) {
            li.appendChild(span('tache-date', `${deuxCh(sch.getDate())}/${deuxCh(sch.getMonth() + 1)}`));
        } else {
            const avecHeure = sch && sch.getTime() >= debut.getTime() && sch.getTime() <= fin.getTime()
                && (sch.getHours() !== 0 || sch.getMinutes() !== 0);
            li.appendChild(span('tache-heure', avecHeure ? `${deuxCh(sch.getHours())}:${deuxCh(sch.getMinutes())}` : ''));
        }
        const coche = document.createElement('button');
        coche.type = 'button';
        coche.className = 'tache-terminer';
        coche.title = 'Terminer la tâche';
        coche.setAttribute('aria-label', 'Terminer : ' + t.description);
        coche.textContent = '✔';
        coche.addEventListener('click', () => terminer(t));
        const nom = document.createElement('button');
        nom.type = 'button';
        nom.className = 'tache-nom';
        nom.title = 'Modifier la tâche';
        nom.textContent = t.description;
        nom.addEventListener('click', () => ouvrirEdition(t.uuid));
        li.append(coche, nom);
        if (!glissee) {
            const min = dureeMinutes(t.estTime);
            li.appendChild(span('tache-duree', min ? formaterMinutes(min) : ''));
            if (due && due.getTime() <= fin.getTime()) {
                li.appendChild(span('tache-echeance',
                    due.getTime() < debut.getTime() ? 'échéance dépassée' : "échéance aujourd'hui"));
            }
        }
        return li;
    }

    // Contexte de la barre nav (All = chaine vide) : le filtre est fait par le serveur,
    // comme sur les autres pages (le filtre d'un contexte est une expression Taskwarrior).
    function contexte() { return window.twNav ? window.twNav.getState().context : ''; }
    function avecContexte(url) {
        const ctx = contexte();
        return ctx ? `${url}?context=${encodeURIComponent(ctx)}` : url;
    }

    // --- Bandeau « Revue hebdo à faire » : tâche +review échue (docs/tags.md), hors contexte ---
    function afficherRevue(tasks) {
        const maintenant = Date.now();
        const nb = (tasks || []).filter((t) => {
            if (!(t.tags || []).includes('review')) return false;
            const wait = dateTW(t.wait), due = dateTW(t.due);
            return !(wait && wait.getTime() > maintenant) && due && due.getTime() <= maintenant;
        }).length;
        const b = $('accueil-revue');
        b.textContent = nb > 1 ? `Revue hebdo à faire (${nb} en attente)` : 'Revue hebdo à faire';
        b.hidden = nb === 0;
    }

    // Contexte actif : requete dediee sans filtre (en All, chargerJour fournit les taches).
    async function chargerRevue() {
        try {
            const r = await fetch('/api/tasks?status=pending');
            if (!r.ok) throw new Error();
            afficherRevue((await r.json()).tasks);
        } catch (e) {
            afficherRevue([]);
        }
    }

    async function chargerJour(revueAussi) {
        const erreur = $('accueil-aujourdhui-erreur');
        try {
            const r = await fetch(avecContexte('/api/tasks'));
            if (!r.ok) throw new Error(`Tâches du jour indisponibles (erreur ${r.status})`);
            const tasks = (await r.json()).tasks || [];
            const maintenant = new Date();
            const debut = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate());
            const fin = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate(), 23, 59, 59);
            const jour = [], glissees = [];
            for (const t of tasks) {
                if ((t.tags || []).includes('goal')) continue;
                const wait = dateTW(t.wait);
                if (wait && wait.getTime() > maintenant.getTime()) continue;
                const sch = dateTW(t.scheduled), due = dateTW(t.due);
                if (sch && sch.getTime() < debut.getTime()) glissees.push(t);
                else if (sch && sch.getTime() <= fin.getTime()) jour.push(t);
                else if (due && due.getTime() <= fin.getTime()) jour.push(t);
            }
            const ts = (t, c) => dateTW(t[c]).getTime();
            glissees.sort((a, b) => ts(a, 'scheduled') - ts(b, 'scheduled'));
            jour.sort((a, b) => {
                if (a.scheduled && b.scheduled) return ts(a, 'scheduled') - ts(b, 'scheduled');
                if (a.scheduled) return -1;
                if (b.scheduled) return 1;
                return ts(a, 'due') - ts(b, 'due');
            });

            const lj = $('accueil-aujourdhui-liste');
            lj.textContent = '';
            jour.forEach(t => lj.appendChild(ligneTache(t, false, debut, fin)));
            const lg = $('accueil-glissees-liste');
            lg.textContent = '';
            glissees.forEach(t => lg.appendChild(ligneTache(t, true, debut, fin)));
            $('accueil-glissees-nb').textContent = glissees.length;
            $('accueil-glissees').hidden = glissees.length === 0;

            $('accueil-aujourdhui-vide').hidden = jour.length > 0;
            const total = $('accueil-aujourdhui-total');
            total.hidden = jour.length === 0;
            if (jour.length) {
                let min = 0, sans = 0;
                jour.forEach(t => { const d = dureeMinutes(t.estTime); if (d) min += d; else sans++; });
                const parts = [`${jour.length} ${jour.length > 1 ? 'tâches' : 'tâche'}`];
                if (min) parts.push(formaterMinutes(min));
                if (sans) parts.push(`${sans} sans durée`);
                total.textContent = parts.join(', ');
            }
            compter(tasks, maintenant);
            if (revueAussi) afficherRevue(tasks);
            erreur.hidden = true;
        } catch (e) {
            erreur.textContent = e.message;
            erreur.hidden = false;
            $('accueil-a-trier').hidden = true;
            $('accueil-non-planifiees').hidden = true;
            if (revueAussi) afficherRevue([]);
        }
    }

    // « À trier » = sans estTime ; « estimée non planifiée » = estTime sans scheduled.
    // Hors +goal, sommeil et +shopping (liste de courses, docs/tags.md).
    function compter(tasks, maintenant) {
        let aTrier = 0, nonPlanifiees = 0;
        for (const t of tasks) {
            const tags = t.tags || [];
            if (tags.includes('goal') || tags.includes('shopping')) continue;
            const wait = dateTW(t.wait);
            if (wait && wait.getTime() > maintenant.getTime()) continue;
            if (!dureeMinutes(t.estTime)) aTrier++;
            else if (!t.scheduled) nonPlanifiees++;
        }
        const a = $('accueil-a-trier'), np = $('accueil-non-planifiees');
        a.textContent = `${aTrier} à trier`;
        np.textContent = nonPlanifiees > 1 ? `${nonPlanifiees} estimées non planifiées`
            : `${nonPlanifiees} estimée non planifiée`;
        a.hidden = false;
        np.hidden = false;
    }

    async function charger() {
        const ctx = contexte();
        await Promise.all([chargerObjectifs(), chargerJour(!ctx), ctx ? chargerRevue() : null]);
    }

    async function chargerObjectifs() {
        const erreur = $('accueil-erreur');
        try {
            const r = await fetch(avecContexte('/api/goals'));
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

    // Ajout rapide : la description seule, sans popup. Le rattachement passe par
    // le « + » de la barre nav (popup complete), qui emet `tw-task-added`.
    let ajoutEnCours = false;
    async function ajouter(e) {
        e.preventDefault();
        const champ = $('accueil-ajout');
        const erreur = $('accueil-ajout-erreur');
        const description = champ.value.trim();
        if (!description || ajoutEnCours) return;
        ajoutEnCours = true;
        try {
            const r = await fetch('/api/task/add', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ description }),
            });
            const d = await r.json().catch(() => null);
            if (!r.ok || !d || !d.success) {
                const raison = (d && (d.error || d.detail || d.message)) || 'erreur ' + r.status + '.';
                erreur.textContent = 'Ajout refusé : ' + raison;
                erreur.hidden = false;
                return;
            }
            erreur.hidden = true;
            champ.value = '';
            await charger();
        } catch (err) {
            erreur.textContent = "Erreur réseau lors de l'ajout.";
            erreur.hidden = false;
        } finally {
            ajoutEnCours = false;
        }
    }

    $('accueil-ajout-form').addEventListener('submit', ajouter);
    document.addEventListener('tw-task-added', () => charger());
    // Les filtres projet/tags de la barre (clientOnly) ne concernent pas l'accueil.
    document.addEventListener('tw-filter-change', (e) => { if (!e.detail || !e.detail.clientOnly) charger(); });

    initEditeur();
    charger();
})();
