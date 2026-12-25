// Semaine type au fond du calendrier : blocs et créneaux d'objectifs, sous les tâches.
// L'image de fond des colonnes, et non des événements : rien à cliquer, rien qui gêne
// la pose d'une tâche ni qui se confonde avec elle. API : GET /api/semaine.
(function () {
    'use strict';

    const { JOURS, minutes, dateTw, couleurs, ranger, CANAL } = window.semaineCommun;
    const CLE = 'calendrier-semaine-type';
    const bascule = document.getElementById('filter-semaine-type');
    const conteneur = document.getElementById('calendar');
    let donnees = { blocs: [], objectifs: [] };

    const xml = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

    // Pas de viewBox : tout en %, pour que le texte garde sa taille quand la colonne s'étire.
    function image(date, debutGrille, finGrille, table) {
        const jour = JOURS[(date.getDay() + 6) % 7];
        const finJour = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
        const total = finGrille - debutGrille;
        const zones = (sources) => ranger(sources.flatMap((s) => (s.creneaux || [])
            .filter((c) => c.jour === jour)
            .map((c) => ({ s, debut: Math.max(minutes(c.debut), debutGrille),
                           fin: Math.min(minutes(c.fin), finGrille) }))
            .filter((z) => z.fin > z.debut)));
        const pct = (m) => (100 * m / total).toFixed(3);
        const dessin = (z, objectif) => {
            const { fond, trait } = table.get(z.s);
            const gauche = 100 * z.voie / z.voies, largeur = 100 / z.voies;
            const y = pct(z.debut - debutGrille), h = pct(z.fin - z.debut);
            const nom = objectif ? z.s.phrase : z.s.nom;
            return `<svg x="${gauche}%" y="${y}%" width="${largeur}%" height="${h}%">`
                + `<rect width="100%" height="100%" fill="${fond}" fill-opacity="${objectif ? 0.13 : 0.6}"/>`
                + `<rect width="${objectif ? 4 : 2}" height="100%" fill="${trait}"/>`
                + `<text x="8" y="13" font-family="sans-serif" font-size="11" fill="${trait}">${xml(nom)}</text></svg>`;
        };
        const actifs = donnees.objectifs.filter((o) => {
            const d = dateTw(o.debut), f = dateTw(o.fin);
            return (!d || d < finJour) && (!f || f >= date);
        });
        const corps = zones(donnees.blocs).map((z) => dessin(z, false)).join('')
            + zones(actifs).map((z) => dessin(z, true)).join('');
        if (!corps) return '';
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${corps}</svg>`;
        // encodeURIComponent laisse passer l'apostrophe et les parenthèses.
        return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    }

    function peindre() {
        if (typeof calendar === 'undefined' || !calendar) return;
        const colonnes = conteneur.querySelectorAll('.toastui-calendar-column');
        const { hourStart = 0, hourEnd = 24 } = calendar.getOptions().week || {};
        const debut = calendar.getDateRangeStart().toDate();
        const table = couleurs(donnees.blocs, donnees.objectifs);
        colonnes.forEach((col, i) => {
            const date = new Date(debut.getFullYear(), debut.getMonth(), debut.getDate() + i);
            const fond = bascule.checked ? image(date, hourStart * 60, hourEnd * 60, table) : '';
            if (col.dataset.semaineFond === fond) return;
            col.dataset.semaineFond = fond;
            col.style.backgroundImage = fond;
            col.style.backgroundSize = '100% 100%';
        });
    }

    async function charger() {
        try {
            const r = await fetch('/api/semaine');
            if (!r.ok) throw new Error('HTTP ' + r.status);
            donnees = await r.json();
            bascule.parentElement.title = 'Blocs et créneaux d’objectifs de la page Objectifs';
        } catch (e) {
            // Un décor manquant ne doit pas gêner la planification : dit sur la bascule.
            bascule.parentElement.title = 'Semaine type illisible : ' + e.message;
        }
        peindre();
    }

    try { bascule.checked = localStorage.getItem(CLE) !== 'false'; } catch { /* reste cochée */ }
    bascule.addEventListener('change', () => {
        try { localStorage.setItem(CLE, String(bascule.checked)); } catch { /* non retenu */ }
        peindre();
    });

    // Toast UI recrée ses colonnes en changeant de vue ou de semaine, sans le dire.
    let prevu = false;
    new MutationObserver(() => {
        if (prevu) return;
        prevu = true;
        requestAnimationFrame(() => { prevu = false; peindre(); });
    }).observe(conteneur, { childList: true, subtree: true });

    if (window.BroadcastChannel) new BroadcastChannel(CANAL).onmessage = charger;
    charger();
}());
