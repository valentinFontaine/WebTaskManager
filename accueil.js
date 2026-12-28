// Page d'accueil : une carte par objectif (GET /api/goals) puis le bloc « Aujourd'hui » (GET /api/tasks).
(function () {
    'use strict';

    const { dateTW, span } = window.ObjectifCard;
    const $ = (id) => document.getElementById(id);

    function message(texte, erreur = false) {
        const m = $('accueil-message');
        m.textContent = texte;
        m.classList.toggle('erreur', erreur);
        m.hidden = !texte;
    }

    function carte(tache) { return window.taskCardManager.createTaskCard(tache, 'full'); }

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

    const deuxCh = (n) => String(n).padStart(2, '0');

    function ligneTache(t, debut, fin) {
        const li = document.createElement('li');
        li.dataset.uuid = t.uuid;
        const sch = dateTW(t.scheduled), due = dateTW(t.due);
        const avecHeure = sch && sch.getTime() >= debut.getTime() && sch.getTime() <= fin.getTime()
            && (sch.getHours() !== 0 || sch.getMinutes() !== 0);
        li.appendChild(span('tache-heure', avecHeure ? `${deuxCh(sch.getHours())}:${deuxCh(sch.getMinutes())}` : ''));
        li.appendChild(carte(t));
        if (due && due.getTime() <= fin.getTime()) {
            li.appendChild(span('tache-echeance',
                due.getTime() < debut.getTime() ? 'échéance dépassée' : "échéance aujourd'hui"));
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
            const jour = [];
            let glissees = 0;
            for (const t of tasks) {
                if ((t.tags || []).includes('goal')) continue;
                const wait = dateTW(t.wait);
                if (wait && wait.getTime() > maintenant.getTime()) continue;
                const sch = dateTW(t.scheduled), due = dateTW(t.due);
                if (sch && sch.getTime() < debut.getTime()) {
                    if (!t.agendaId) glissees++; // une reunion passee ne se replanifie pas
                }
                else if (sch && sch.getTime() <= fin.getTime()) jour.push(t);
                else if (due && due.getTime() <= fin.getTime()) jour.push(t);
            }
            const ts = (t, c) => dateTW(t[c]).getTime();
            jour.sort((a, b) => {
                if (a.scheduled && b.scheduled) return ts(a, 'scheduled') - ts(b, 'scheduled');
                if (a.scheduled) return -1;
                if (b.scheduled) return 1;
                return ts(a, 'due') - ts(b, 'due');
            });

            await window.taskCardManager.templatesReady;
            const lj = $('accueil-aujourdhui-liste');
            lj.textContent = '';
            jour.forEach(t => lj.appendChild(ligneTache(t, debut, fin)));
            const replanifier = $('accueil-a-replanifier');
            replanifier.textContent = `${glissees} ${glissees > 1 ? 'tâches' : 'tâche'} à replanifier`;
            replanifier.hidden = glissees === 0;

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
            $('accueil-a-replanifier').hidden = true;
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

            await window.taskCardManager.templatesReady;
            const liste = $('accueil-objectifs');
            liste.textContent = '';
            goals.forEach(g => liste.appendChild(window.ObjectifCard.creer(g, carte)));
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

    window.ObjectifCard.monterCartes({ modalId: 'accueil-task-editor', message, recharger: charger });
    charger();
})();
