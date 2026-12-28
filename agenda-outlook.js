/**
 * Agenda Outlook sur le calendrier : etat de la derniere lecture, « Relire Outlook »,
 * bandeau des changements (tests/agendas.spec.js).
 *
 * Le plan n'est jamais recalcule sans un clic. Le rendu des reunions elles-memes est
 * dans calendar-planner.js.
 */
const AgendaOutlook = (() => {
    const PERIODE = 60000; // le serveur relit Outlook de son cote ; ici, on lit son etat
    const $ = id => document.getElementById(id);
    const deux = n => String(n).padStart(2, '0');

    let etat = null;
    let recharger = () => {};
    let redessiner = () => {};
    let refus = '';              // dernier refus a la main, jusqu'a la lecture suivante
    let connusAuLancement = null; // changements affiches quand le calcul est parti
    let prisEnCompte = false;    // le plan affiche integre deja les changements

    const heure = d => `${deux(d.getHours())}:${deux(d.getMinutes())}`;
    const jour = d => `${d.toLocaleDateString('fr-FR', { weekday: 'short' })} `
        + `${deux(d.getDate())}/${deux(d.getMonth() + 1)}`;

    function quand(texte) {
        const d = new Date(texte), maintenant = new Date();
        const minutes = Math.floor((maintenant - d) / 60000);
        if (minutes < 1) return "à l'instant";
        if (minutes < 60) return `il y a ${minutes} min`;
        const hier = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate() - 1);
        if (d.toDateString() === maintenant.toDateString()) return `il y a ${Math.floor(minutes / 60)} h`;
        if (d.toDateString() === hier.toDateString()) return `hier ${heure(d)}`;
        return `${jour(d)} ${heure(d)}`;
    }

    // 20261221T093000Z -> « lun. 21/12 10:30 »
    function dateTW(texte) {
        const d = dateTaskwarrior(texte);
        return d ? `${jour(d)} ${heure(d)}` : 'sans date';
    }

    function afficherEtat() {
        const { derniere, derniere_reussie: reussie, signalements } = etat;
        const avant = reussie ? ` · dernière lecture ${quand(reussie)}` : ' · jamais lu';
        let niveau, texte;
        if (refus) {
            [niveau, texte] = ['ferme', refus];
        } else if (!derniere) {
            [niveau, texte] = ['jamais', 'Agenda pas encore lu'];
        } else if (!derniere.succes) {
            [niveau, texte] = derniere.outlook_ferme
                ? ['ferme', 'Outlook fermé' + avant] : ['echec', 'Lecture en échec' + avant];
        } else if (signalements.some(s => s.genre === 'lecture_douteuse')) {
            [niveau, texte] = ['ferme', 'Lecture incomplète' + avant];
        } else {
            [niveau, texte] = ['ok', `Agenda lu ${quand(reussie)}`];
        }
        const journees = signalements.filter(s => s.genre === 'journee_entiere');
        const bulle = [derniere && !derniere.succes ? derniere.message : ''];
        if (journees.length) {
            bulle.push('Journées entières, non importées : '
                + journees.map(s => `${s.titre} (${dateTW(s.debut).slice(0, -6)})`).join(', '));
        }
        const el = $('agenda-etat');
        el.textContent = texte;
        el.dataset.niveau = niveau;
        el.title = bulle.filter(Boolean).join('\n');
    }

    const MOTS = { deplacee: 'déplacée', annulee: 'annulée', ajoutee: 'ajoutée', modifiee: 'modifiée' };
    const CHAMPS = { estTime: 'durée', description: 'titre', tags: 'tags' };

    function resume(changements) {
        return Object.entries(MOTS).map(([genre, mot]) => {
            const n = changements.filter(c => c.genre === genre).length;
            return n && { n, mot };
        }).filter(Boolean).map(({ n, mot }, rang) => {
            const s = n > 1 ? 's' : '';
            return `${n} ${rang === 0 ? `réunion${s} ` : ''}${mot}${s}`;
        }).join(', ') + '.';
    }

    function ligne(c) {
        if (c.genre === 'deplacee') return `${c.titre} : ${dateTW(c.avant)} → ${dateTW(c.apres)}`;
        let texte = `${c.titre} (${dateTW(c.debut)}) : ${MOTS[c.genre] || c.genre}`;
        if (c.genre === 'modifiee') {
            texte += ` (${(c.champs || []).map(x => CHAMPS[x] || x).join(', ')})`;
        }
        const n = (c.dependants || []).length;
        return texte + '.' + (n ? ` ${n} tâche${n > 1 ? 's' : ''} en dépendai${n > 1 ? 'en' : ''}t.` : '');
    }

    function afficherBandeau() {
        const { changements } = etat;
        $('agenda-bandeau').hidden = changements.length === 0;
        $('agenda-bandeau-titre').textContent = prisEnCompte
            ? 'Agenda modifié, pris en compte dans ce plan' : 'Agenda modifié depuis le dernier plan';
        $('agenda-bandeau-resume').textContent = resume(changements);
        $('agenda-recalculer-btn').hidden = prisEnCompte;
        $('agenda-detail').replaceChildren(...changements.map(c => {
            const li = document.createElement('li');
            li.textContent = ligne(c);
            li.title = (c.dependants || []).join('\n');
            return li;
        }));
    }

    const cle = liste => JSON.stringify(liste);

    /** Relit l'etat du serveur. Rend false s'il est illisible : la page garde le
     * dernier connu, le calendrier n'en depend pas. */
    async function lire() {
        let nouveau;
        try {
            const corps = await (await fetch('/api/agendas/etat')).json();
            if (!corps.success) return false;
            nouveau = corps.data;
        } catch (e) {
            console.warn("Etat de l'agenda indisponible :", e.message);
            return false;
        }
        const avant = etat;
        etat = nouveau;
        if (!avant) prisEnCompte = !etat.recalculer; // un calcul est parti depuis
        if (avant && cle(avant.derniere) !== cle(etat.derniere)) refus = '';
        if (avant && cle(avant.changements) !== cle(etat.changements)) {
            prisEnCompte = false;
            if (etat.changements.length) recharger();
        }
        if (cle(avant ? avant.provisoires : []) !== cle(etat.provisoires)) redessiner();
        afficherEtat();
        afficherBandeau();
        return true;
    }

    async function relire() {
        const btn = $('relire-agenda-btn');
        btn.disabled = true;
        $('agenda-etat').textContent = 'Lecture en cours…';
        refus = '';
        try {
            const reponse = await fetch('/api/agendas', { method: 'POST' });
            const corps = await reponse.json();
            // success: false est deja dans l'etat ; un 409 ou un 500, non.
            if (!reponse.ok) refus = corps.detail || `Erreur ${reponse.status}`;
            if (corps.success) recharger();
        } catch (e) {
            refus = 'Erreur réseau : ' + e.message;
        }
        if (!await lire() && !etat) $('agenda-etat').textContent = refus || 'État indisponible';
        else afficherEtat();
        btn.disabled = false;
    }

    async function marquerVu() {
        try {
            const reponse = await fetch('/api/agendas/vu', { method: 'POST' });
            if (!reponse.ok) throw new Error(`erreur ${reponse.status}`);
        } catch (e) {
            console.warn('Changements non marqués comme vus :', e.message);
        }
        await lire();
    }

    function calculLance() {
        connusAuLancement = new Set((etat ? etat.changements : []).map(cle));
    }

    /** Le serveur relit Outlook juste avant de calculer. Ce qu'il y a trouve est dans
     * le plan mais n'a pas ete montre : ne pas l'effacer. */
    async function calculTermine() {
        const connus = connusAuLancement || new Set();
        connusAuLancement = null;
        if (!await lire() || !etat.changements.length) return;
        if (etat.changements.every(c => connus.has(cle(c)))) return marquerVu();
        prisEnCompte = true;
        afficherBandeau();
    }

    function initialiser(options) {
        ({ recharger, redessiner } = options);
        $('relire-agenda-btn').addEventListener('click', relire);
        $('agenda-ignorer-btn').addEventListener('click', marquerVu);
        $('agenda-recalculer-btn').addEventListener('click', options.recalculer);
        $('agenda-detail-btn').addEventListener('click', () => {
            const detail = $('agenda-detail');
            detail.hidden = !detail.hidden;
            $('agenda-detail-btn').setAttribute('aria-expanded', String(!detail.hidden));
        });
        lire();
        setInterval(() => { if (!document.hidden) lire(); }, PERIODE);
    }

    return {
        initialiser, calculLance, calculTermine,
        estProvisoire: uuid => !!etat && etat.provisoires.includes(uuid),
    };
})();
