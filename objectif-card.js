// Carte d'un objectif et montage des TaskCards, communs à l'accueil et à la revue.
(function () {
    'use strict';

    const LIBELLES = {
        a_l_heure: "À l'heure", a_risque: 'À risque', en_retard: 'En retard',
        non_commence: 'Pas commencé', atteint: 'Atteint', non_atteint: 'Non atteint',
        non_calcule: 'Non calculé',
    };
    const SANS_ATTENDU = ['non_commence', 'atteint', 'non_atteint'];

    // Nombre à la française, au plus une décimale, zéros inutiles retirés.
    function nombre(n) {
        return String(Math.round(n * 10) / 10).replace('.', ',');
    }

    function heures(minutes) { return nombre(minutes / 60) + ' h'; }

    function avancement(g) {
        const s = g.statut;
        if (s && g.nature === 'deliverable') {
            const total = g.taches ? g.taches.terminees + g.taches.restantes : 0;
            return total ? `${g.taches.terminees} / ${total} ${total > 1 ? 'tâches terminées' : 'tâche terminée'}` : '';
        }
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

    // 20261221T093000Z -> Date
    function dateTW(s) {
        const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s || '');
        return m ? new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
    }

    function bloc(balise, classe, texte = '') {
        const el = document.createElement(balise);
        el.className = classe;
        el.textContent = texte;
        return el;
    }

    // Part faite et attendu à date, en % ; null s'il n'y a rien à montrer.
    function progression(g) {
        const s = g.statut;
        if (!s) return null;
        const borne = (v) => Math.max(0, Math.min(100, v));
        if (g.nature === 'deliverable') {
            const total = g.taches ? g.taches.terminees + g.taches.restantes : 0;
            return total ? { fait: Math.round(borne(100 * g.taches.terminees / total)), attendu: null } : null;
        }
        if (s.realise == null || !s.cible) return null;
        const attendu = SANS_ATTENDU.includes(s.statut) || s.attendu == null
            ? null : borne(100 * s.attendu / s.cible);
        return { fait: Math.round(borne(100 * s.realise / s.cible)), attendu };
    }

    function barre(p, code) {
        const b = bloc('div', 'objectif-barre');
        b.setAttribute('role', 'progressbar');
        b.setAttribute('aria-label', 'Part faite');
        b.setAttribute('aria-valuemin', '0');
        b.setAttribute('aria-valuemax', '100');
        b.setAttribute('aria-valuenow', String(p.fait));
        b.dataset.statut = code;
        const fait = bloc('div', 'objectif-barre-fait');
        fait.style.width = p.fait + '%';
        b.appendChild(fait);
        if (p.attendu != null) {
            const repere = bloc('div', 'objectif-barre-attendu');
            repere.style.left = p.attendu + '%';
            repere.title = 'Attendu à ce jour';
            b.appendChild(repere);
        }
        return b;
    }

    // En jours calendaires locaux (l'UTC des jours locaux ignore l'heure d'été).
    function delai(g) {
        const debut = dateTW(g.debut), fin = dateTW(g.fin);
        if (!debut || !fin) return '';
        const jour = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
        const auj = jour(new Date());
        const jours = (n) => `${n} ${n > 1 ? 'jours' : 'jour'}`;
        if (auj < jour(debut)) return 'commence dans ' + jours(jour(debut) - auj);
        const reste = jour(fin) - auj;
        if (reste < 0) return 'terminé';
        return reste === 0 ? 'dernier jour' : 'reste ' + jours(reste);
    }

    function creer(g, carte) {
        const li = document.createElement('li');
        li.dataset.uuid = g.uuid;
        const code = g.statut ? g.statut.statut : 'aucun';
        const st = span('objectif-statut', g.statut ? (LIBELLES[code] || code) : 'Fiche invalide');
        st.dataset.statut = code;

        const tete = bloc('div', 'objectif-tete');
        tete.append(bloc('strong', 'objectif-phrase', g.phrase), st);
        const meta = bloc('div', 'objectif-meta');
        meta.append(span('objectif-projet', g.projet || ''), span('objectif-delai', delai(g)));
        li.append(tete, meta);

        const p = progression(g);
        if (p) li.appendChild(barre(p, code));
        li.appendChild(bloc('div', 'objectif-avancement', avancement(g)));

        const n = g.statut ? g.statut.sans_duree : 0;
        if (n > 0) li.appendChild(bloc('div', 'objectif-sans-duree', `${n} ${n > 1 ? 'tâches' : 'tâche'} sans durée`));

        const prochaine = bloc('div', 'objectif-prochaine');
        if (g.prochaine) prochaine.appendChild(carte(g.prochaine));
        else prochaine.textContent = 'Aucune tâche';
        li.append(bloc('div', 'objectif-libelle', 'Prochaine tâche'), prochaine);
        return li;
    }

    // Les cartes (task-card.js) passent par les globales `taskCardManager` et
    // `taskEditor` ; `message(texte, erreur)` et `recharger()` sont ceux de la page.
    function monterCartes({ modalId, message, recharger }) {
        let editeur = null;
        function initEditeur() {
            if (editeur || typeof TaskEditor === 'undefined') return;
            editeur = new TaskEditor({
                showAllFields: true,
                priorityFormat: 'letters',
                language: 'fr',
                modalId,
                onSaveSuccess: () => { message(''); recharger(); },
                onSaveError: (e) => message(e || "Erreur lors de l'enregistrement.", true),
                onCancel: () => {},
            });
        }

        // createModal() charge son gabarit par fetch : showForTask() appelé avant la fin
        // relance createModal et laisse deux popups (même garde que nav.js).
        function editeurPret() {
            return new Promise((resolve) => {
                (function verifier() {
                    if (editeur.modal && editeur.template) resolve();
                    else setTimeout(verifier, 20);
                }());
            });
        }

        // `showForTask` attend l'unique TaskEditor de la page.
        function initCartes() {
            window.taskEditor = {
                showForTask: async (tache) => {
                    initEditeur();
                    if (!editeur) return;
                    message('');
                    await editeurPret();
                    editeur.showForTask(tache);
                },
            };
            // Toute action réussie relit tout ; seul `success` fait foi.
            window.taskCardManager = new TaskCardManager(new TaskActionHandler({
                onTaskUpdate: () => recharger(),
                onTaskDelete: () => recharger(),
                showNotification: (texte, type) => {
                    if (type === 'error') message('Action refusée : ' + texte, true);
                    else message('Action effectuée.');
                },
            }));
        }
        initEditeur();
        initCartes();
    }

    window.ObjectifCard = { creer, monterCartes, dateTW, span };
})();
