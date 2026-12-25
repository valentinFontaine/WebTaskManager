// Semaine type : ce que partagent la grille (semaine.js) et le fond du calendrier
// (semaine-fond.js). Expose window.semaineCommun.
(function () {
    'use strict';

    const JOURS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

    // Blocs : bleu = travail, vert = perso, pâles car ils servent de fond.
    // Objectifs : couleurs franches, choisies hors du bleu et du vert.
    const BLOCS = {
        pro: [['#dce9f9', '#3f78bd'], ['#cfdcf3', '#4a5fa8'], ['#d6eef6', '#2f86a3']],
        perso: [['#dff2e1', '#3f8f52'], ['#eaf3d3', '#74892c'], ['#d3efe8', '#2b8873']],
    };
    const OBJECTIFS = ['#c2570c', '#7c3aad', '#b8306b', '#8a5a2b', '#a32626', '#5b5570'];

    // La fin de journée s'écrit 23:59 (« 24:00 » n'est pas une heure) mais vaut 24 h.
    function minutes(heure) {
        const [h, m] = heure.split(':').map(Number);
        return heure === '23:59' ? 1440 : h * 60 + m;
    }

    function heure(min) {
        if (min >= 1440) return '23:59';
        return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    }

    function dateTw(tw) {
        const r = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(tw || '');
        return r ? new Date(Date.UTC(+r[1], r[2] - 1, +r[3], +r[4], +r[5], +r[6])) : null;
    }

    // Couleurs par rang, les mêmes sur les deux écrans : les blocs dans l'ordre reçu (par
    // date de création, semaine.py), pour qu'un ajout ne recolore pas les autres ; les
    // objectifs par uuid, car /api/goals et /api/semaine ne les rendent pas dans le même ordre.
    // `sources` : {uuid, genre} pour un bloc, sans genre pour un objectif.
    function couleurs(blocs, objectifs) {
        const table = new Map();
        const parUuid = (a, b) => String(a.uuid).localeCompare(String(b.uuid));
        for (const genre of ['pro', 'perso']) {
            blocs.filter((b) => b.genre === genre).forEach((b, i) => {
                const [fond, trait] = BLOCS[genre][i % BLOCS[genre].length];
                table.set(b, { fond, trait });
            });
        }
        [...objectifs].sort(parUuid).forEach((o, i) => {
            const trait = OBJECTIFS[i % OBJECTIFS.length];
            table.set(o, { fond: trait, trait });
        });
        return table;
    }

    // Range côte à côte ce qui se chevauche : pose `voie` et `voies` sur chaque
    // {debut, fin} (minutes, même jour).
    function ranger(elements) {
        const tries = [...elements].sort((a, b) => a.debut - b.debut || b.fin - a.fin);
        let groupe = [], finGroupe = -1;
        const clore = () => {
            const voies = 1 + Math.max(-1, ...groupe.map((e) => e.voie));
            for (const e of groupe) e.voies = voies;
            groupe = [];
        };
        for (const e of tries) {
            if (e.debut >= finGroupe) { clore(); finGroupe = -1; }
            const prises = new Set(groupe.filter((g) => g.fin > e.debut).map((g) => g.voie));
            e.voie = 0;
            while (prises.has(e.voie)) e.voie++;
            groupe.push(e);
            finGroupe = Math.max(finGroupe, e.fin);
        }
        clore();
        return tries;
    }

    window.semaineCommun = { JOURS, minutes, heure, dateTw, couleurs, ranger, CANAL: 'semaine-type' };
}());
